//! Native Figma `.fig` export from authored Futureox [`Document`] models.
//!
//! Encodes a complete self-describing `fig-kiwi` v106 `canvas.fig` stream
//! (embedded binary Kiwi schema + raw-deflated `Message { nodeChanges, blobs }`)
//! packaged inside a ZIP32 `.fig` bundle alongside `meta.json` and `images/<sha1>`.
use super::Error;
use super::blend::blend_enum;
use crate::boolean::Operation as BooleanOp;
use crate::components::PropertyKind;
use crate::layout::{Align, Anchor, Flow, GridTrack, SizeMode};
use crate::math::{Point, Transform};
use crate::path::{Command, Path};
use crate::scene::{Document, Edge, Effect, Network, Node, Paint, Vertex};
use futureox_design_formats::fig::encode_snapshot;
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
mod bindings;
mod gradients;
mod grid;
mod retention;
mod slots;
mod tint;
use bindings::{
    attach_color_binding, attach_effect_bindings, attach_paint_bindings,
    has_unrepresentable_paint_binding, override_bindings_attached,
};
use grid::*;
mod attribution;
#[cfg(target_arch = "wasm32")]
pub(crate) use attribution::{export_fig_relaxed_report_owned, export_fig_report_owned};
mod compat;
mod easing;
mod override_styles;
mod overlay;
mod overrides;
mod prototype_encoding;
mod text_encoding;
mod variables;
/// `centerDashes` only changes geometry when there is an actual dash pattern.
/// Solid strokes imported from Sketch commonly carry the default `true` flag;
/// FIG has no field for it, and without dashes there is no visual difference.
pub(super) fn stroke_center_dashes_unrepresentable(stroke: &crate::scene::Stroke) -> bool {
    stroke.center_dashes && !stroke.dash.trim().is_empty()
}
use prototype_encoding::position_key;
use text_encoding::{unrepresentable_text_style, write_line_direction};

const OVERRIDE_CORNER_KEYS: [(&str, usize); 4] = [
    ("rectangleTopLeftCornerRadius", 0),
    ("rectangleTopRightCornerRadius", 1),
    ("rectangleBottomRightCornerRadius", 2),
    ("rectangleBottomLeftCornerRadius", 3),
];
fn guid_json(pair: (u32, u32)) -> Value {
    json!({ "sessionID": pair.0, "localID": pair.1 })
}

fn parse_dash_vals(dash: &str) -> Vec<f64> {
    dash.split(|c: char| c.is_ascii_whitespace() || c == ',')
        .filter(|part| !part.is_empty())
        .filter_map(|part| part.parse::<f64>().ok())
        .filter(|value| value.is_finite() && *value >= 0.)
        .collect()
}

fn cut_corner_style_enum(style: Option<crate::scene::CornerStyle>) -> &'static str {
    match style {
        None | Some(crate::scene::CornerStyle::Rounded) => "ROUNDED",
        Some(crate::scene::CornerStyle::Angled) => "ANGLED",
        Some(crate::scene::CornerStyle::InsideSquare) => "INSIDE_SQUARE",
        Some(crate::scene::CornerStyle::InsideArc) => "INSIDE_ARC",
    }
}
fn encode_stroke_data_entries(
    strokes: &[crate::scene::Stroke],
    stroke_paints: &[Value],
    has_endpoint_styles: bool,
) -> Result<Value, Error> {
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
            )?),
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
    Ok(json!({
        "strokes": entries,
        "version": 1,
    }))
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
mod prototype_wire;
use prototype_wire::synthesized_end_actions;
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

fn size_mode_enum(mode: SizeMode) -> &'static str {
    match mode {
        SizeMode::Hug => "RESIZE_TO_FIT_WITH_IMPLICIT_SIZE",
        SizeMode::Fixed | SizeMode::Fill | SizeMode::Relative => "FIXED",
    }
}

fn stroke_cap_enum(cap: &str, marker: crate::stroke::Marker) -> Result<&'static str, Error> {
    use crate::stroke::Marker;
    match marker {
        Marker::None => Ok(match cap { "round" => "ROUND", "square" => "SQUARE", _ => "NONE" }),
        Marker::Arrow => Ok("ARROW_LINES"),
        Marker::Triangle => Ok("ARROW_EQUILATERAL"),
        Marker::Diamond => Ok("DIAMOND_FILLED"),
        Marker::Circle => Ok("CIRCLE_FILLED"),
        Marker::Square | Marker::Bar | Marker::ReversedTriangle | Marker::OpenCircle | Marker::OpenSquare =>
            Err(unsupported(format!("FIG export cannot preserve endpoint marker {marker:?}"))),
    }
}

fn marker_style_enum(marker: crate::stroke::Marker, cap: &str) -> &'static str {
    use crate::stroke::Marker;
    if let Some(name) = marker.fig_cap_name() {
        return name;
    }
    match marker {
        // Square/Bar markers are archived in futureoxStrokeCap because the
        // Figma StrokeCap enum has no values for them.
        Marker::Square | Marker::Bar => "NONE",
        Marker::None => match cap {
            "round" => "ROUND",
            "square" => "SQUARE",
            _ => "NONE",
        },
        _ => "NONE",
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
    let endpoint_style = |marker: Marker| match marker {
        Marker::Square => ("NONE", Some("SQUARE_FILLED")),
        Marker::Bar => ("NONE", Some("BAR")),
        Marker::ReversedTriangle => ("TRIANGLE_FILLED", Some("REVERSED_TRIANGLE")),
        Marker::OpenCircle => ("NONE", Some("CIRCLE_OPEN")),
        Marker::OpenSquare => ("NONE", Some("SQUARE_OPEN")),
        other => (marker_style_enum(other, &stroke.cap), None),
    };
    let style_json = |id: u32, (cap, marker): (&'static str, Option<&'static str>)| {
        let mut entry = Map::new();
        entry.insert("styleID".into(), json!(id));
        entry.insert("strokeCap".into(), json!(cap));
        if let Some(marker) = marker {
            entry.insert("futureoxStrokeCap".into(), json!(marker));
        }
        Value::Object(entry)
    };
    let start_style = endpoint_style(stroke.start_marker);
    let end_style = endpoint_style(stroke.end_marker);
    let mut styles = vec![0_u32; net.vertices.len()];
    let table = if start_style == end_style {
        styles[start] = 1;
        styles[end] = 1;
        vec![style_json(1, start_style)]
    } else {
        styles[start] = 1;
        styles[end] = 2;
        vec![style_json(1, start_style), style_json(2, end_style)]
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
        || source
            .smoothings
            .as_ref()
            .is_some_and(|values| values.iter().any(|&v| v != 0.))
        || source
            .network
            .curve_modes
            .as_ref()
            .is_some_and(|m| !m.is_empty())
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
    if let Some(bytes) = super::image_cache::resolve_export_asset(data_url) { return Ok(bytes); }
    let payload = data_url
        .split_once(";base64,")
        .map(|(_, b64)| b64)
        .ok_or_else(|| Error::Unsupported("FIG image export requires a base64 image data URL".into()))?;
    crate::data_uri::decode_base64_payload(payload)
        .map_err(|e| Error::Malformed(format!("invalid image base64: {e}")))
}

fn encode_network_blob(net: &Network, vertex_styles: Option<&[u32]>, include_regions: bool) -> Result<Vec<u8>, Error> {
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
    if include_regions
        && let Ok(faces) = net.faces()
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

    if include_regions
        && net.filled_faces.as_ref().is_some_and(|faces| faces.is_empty())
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
    grid: Option<(u32, u32)>,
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
    image_hash_cache: HashMap<[u8; 32], [u8; 20]>,
    brush_guids: HashMap<[u8; 32], (u32, u32)>,
    brush_changes: Vec<Value>,
    brush_carrier: Option<((u32, u32), usize)>,
    blobs: Vec<Vec<u8>>,
    omitted_preset_formats: BTreeSet<String>,
    /// Content-free names of authored settings this archive cannot carry.
    /// A FIG reader that ignores them would silently change the layout.
    fidelity_notes: BTreeSet<String>,
    fidelity_affected: BTreeSet<attribution::AffectedNote>,
    page_index: attribution::PageIndex,
    /// Source line boxes retained per node guid key (`sessionID:localID`).
    retained_line_box_baselines: BTreeMap<String, String>,
    /// Font source digests retained per node guid key (`sessionID:localID`).
    retained_font_sources: BTreeMap<String, Value>,
    retention: retention::ExportRetention,
    /// Sketch re-export keeps the historical LINE records byte-for-byte; the
    /// legacy 117 fixture is a wire-compatibility oracle for that path.
    legacy_sketch_lines: bool,
    prototype_starting_points: BTreeMap<String, Value>,
    overlay_frame_settings: HashMap<String, Map<String, Value>>,
    overlay_frame_conflicts: HashMap<String, bool>,
}

const FIDELITY_NOTE_CAP: usize = 256;

fn unsupported(message: String) -> Error { Error::Unsupported(message) }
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
            image_hash_cache: HashMap::new(),
            brush_guids: HashMap::new(),
            brush_changes: Vec::new(),
            brush_carrier: None,
            blobs: Vec::new(),
            omitted_preset_formats: BTreeSet::new(),
            fidelity_notes: BTreeSet::new(),
            fidelity_affected: BTreeSet::new(),
            page_index: attribution::PageIndex::new(doc),
            retained_line_box_baselines: BTreeMap::new(),
            retained_font_sources: BTreeMap::new(),
            retention: Default::default(),
            legacy_sketch_lines: doc.design_system.as_ref().is_some_and(|system| {
                system
                    .sketch_containers
                    .keys()
                    .any(|key| key.starts_with("sketch") || key == "currentPageIndex")
            }),
            prototype_starting_points: crate::fig_prototype::prototype_starting_points(doc),
            overlay_frame_settings: HashMap::new(),
            overlay_frame_conflicts: HashMap::new(),
        };
        let (overlay_frames, overlay_conflicts) = overlay::collect_overlay_frame_settings(doc);
        exp.overlay_frame_settings = overlay_frames;
        exp.overlay_frame_conflicts = overlay_conflicts;
        exp.note_unrepresentable_export_features();
        for node in doc.nodes.values() {
            if crate::interop::sketch_reserves_space(doc, node) {
                exp.note_fidelity("sketch-stack-preserve-space-when-hidden-not-expressible-in-fig", "layout", Some(&node.id));
            }
        }
        if doc.reviews.iter().any(|review| review.kind == "comment") {
            exp.note_fidelity("document-comments-not-expressible-in-fig", "reviews", None);
        }
        let has_source_brushes = doc
            .nodes
            .values()
            .any(|n| is_fig_source_vector_brush(doc, n));
        let wants_internal_assets = has_source_brushes
            || doc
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
                let max_row = crate::layout::grid_placed_row_count(doc, cid);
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
        let cache_key = if data_url.len() >= 1024 {
            let key = futureox_design_native_accel::sha256_digest(data_url.as_bytes());
            if let Some(&hash20) = self.image_hash_cache.get(&key) {
                return Ok(hash20.iter().map(|&b| Value::from(b as u64)).collect());
            }
            Some(key)
        } else {
            None
        };
        let bytes = decode_data_url_image(data_url)?;
        let hash20 = crate::native_accel::sha1_digest(&bytes);
        let hex = futureox_design_foundation::hex::encode_lower(&hash20);
        self.images.entry(hex).or_insert(bytes);
        if let Some(key) = cache_key {
            self.image_hash_cache.insert(key, hash20);
        }
        Ok(hash20.iter().map(|&b| Value::from(b as u64)).collect())
    }

    fn ensure_brush_master(
        &mut self,
        brush: &crate::vector_brush::VectorBrush,
    ) -> Result<(u32, u32), Error> {
        let net_bytes = encode_network_blob(&brush.source, None, true)?;
        let mut hasher = futureox_design_native_accel::Sha256Stream::new();
        hasher.update(brush.mode.as_bytes());
        hasher.update(&[0u8]);
        hasher.update(&net_bytes);
        let key = hasher.finalize();
        if let Some(&gid) = self.brush_guids.get(&key) {
            return Ok(gid);
        }
        let gid = self.alloc_guid(1);
        let (carrier_gid, next_child) = self
            .brush_carrier
            .as_mut()
            .ok_or_else(|| Error::Unsupported("missing internal canvas for brush master".into()))?;
        let carrier = *carrier_gid;
        let pos = figma_sort_position(*next_child);
        *next_child += 1;
        let (fill_path, _) = brush.source.paths().map_err(Error::Malformed)?;
        let mut bx0 = f64::INFINITY;
        let mut by0 = f64::INFINITY;
        let mut bx1 = f64::NEG_INFINITY;
        let mut by1 = f64::NEG_INFINITY;
        for v in &brush.source.vertices {
            bx0 = bx0.min(v.x);
            by0 = by0.min(v.y);
            bx1 = bx1.max(v.x);
            by1 = by1.max(v.y);
        }
        let bw = if bx1 > bx0 {
            (bx1 - bx0).max(0.01)
        } else {
            1.0
        };
        let bh = if by1 > by0 {
            (by1 - by0).max(0.01)
        } else {
            1.0
        };
        let net_blob_id = self.push_blob(net_bytes);
        let mut node = Map::new();
        node.insert("guid".into(), guid_json(gid));
        node.insert("phase".into(), json!("CREATED"));
        node.insert(
            "parentIndex".into(),
            json!({ "guid": guid_json(carrier), "position": pos }),
        );
        node.insert("type".into(), json!("BRUSH"));
        node.insert("name".into(), json!("Brush"));
        node.insert("visible".into(), json!(false));
        node.insert("opacity".into(), json!(1.0));
        node.insert("blendMode".into(), json!("PASS_THROUGH"));
        node.insert("size".into(), json!({ "x": bw, "y": bh }));
        node.insert("transform".into(), matrix_json(Transform::default()));
        node.insert("strokeWeight".into(), json!(0.0));
        node.insert("strokeAlign".into(), json!("CENTER"));
        node.insert("strokeJoin".into(), json!("BEVEL"));
        node.insert(
            "brushType".into(),
            json!(if brush.mode == "stretch" {
                "STRETCH"
            } else {
                "SCATTER"
            }),
        );
        node.insert(
            "vectorData".into(),
            json!({
                "vectorNetworkBlob": net_blob_id,
                "normalizedSize": { "x": bw, "y": bh },
            }),
        );
        if !fill_path.commands.is_empty() {
            let cmd_blob_id = self.push_blob(encode_commands_blob(&fill_path));
            let rule = if brush.source.fill_rule == "evenodd" {
                "ODD"
            } else {
                "NONZERO"
            };
            node.insert(
                "fillGeometry".into(),
                json!([{ "windingRule": rule, "commandsBlob": cmd_blob_id, "styleID": 0 }]),
            );
        }
        self.brush_guids.insert(key, gid);
        self.brush_changes.push(Value::Object(node));
        Ok(gid)
    }

    fn encode_paint(&mut self, p: &Paint, bound_var: Option<&str>, note_node: Option<&str>, note_property: &str) -> Result<Value, Error> {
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
            "shader" => {
                m.insert("type".into(), json!("SOLID")); let mut rgba = parse_color_rgba(self.doc, &p.color)?; let combined_opacity = (rgba[3] * p.opacity).clamp(0., 1.); rgba[3] = 1.0;
                m.insert("color".into(), color_json(rgba)); m.insert("opacity".into(), json!(combined_opacity));
                if let Some(shader) = &p.shader { m.insert("shaderCode".into(), json!(shader.source)); m.insert("shaderData".into(), json!(serde_json::to_string(shader).unwrap_or_default())); }
            }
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
                let transform = if let Some(t) = p.transform {
                    let uv = if matches!(p.kind.as_str(), "angular" | "diamond") && p.angle != 0. {
                        t.concat(gradients::angle_transform(p.angle))
                    } else {
                        t
                    };
                    uv.inverse().unwrap_or_default()
                } else if p.kind == "linear" && p.angle != 0. {
                    gradients::linear_angle_transform(p.angle)
                } else if matches!(p.kind.as_str(), "angular" | "diamond") && p.angle != 0. {
                    gradients::angle_transform(p.angle)
                        .inverse()
                        .unwrap_or_default()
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
                    if adj.highlight_shadow_threshold
                        != crate::image_adjust::ImageAdjust::mid_threshold()
                    {
                        self.note_fidelity(
                            "image-adjust-highlight-shadow-threshold-not-expressible-in-fig",
                            note_property,
                            note_node,
                        );
                    }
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
            "shader" => {
                m.insert("type".into(), json!("GRAIN"));
                if let Some(shader) = &e.shader {
                    m.insert("shaderCode".into(), json!(shader.source));
                    m.insert("shaderData".into(), json!(serde_json::to_string(shader).unwrap_or_default()));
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
            "grid" => {
                let _: Vec<crate::scene::LayoutGrid> = serde_json::from_value(style.value.clone())
                    .map_err(|_| {
                        Error::Unsupported(format!(
                            "FIG export cannot preserve grid style `{}`",
                            style.name
                        ))
                    })?;
                parts.grid = Some(self.alloc_guid(1));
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
                    !style.hidden_from_publishing,
                );
                let mut paints = Vec::new();
                for (i, fill) in fills.iter().enumerate() {
                    let bound = style
                        .bindings
                        .get(&format!("fills.{i}.color"))
                        .map(String::as_str);
                    let mut encoded = self.encode_paint(fill, bound, None, &format!("designSystem.styles.{id}.value"))?;
                    attach_paint_bindings(
                        self.doc,
                        &style.bindings,
                        &format!("fills.{i}"),
                        fill,
                        &self.var_guids,
                        &mut encoded,
                    )?;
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
                    !style.hidden_from_publishing,
                );
                self.write_style_strokes(&style.strokes, &style.name, &mut node)?;
                if let Some(paints) = node.get_mut("strokePaints").and_then(Value::as_array_mut) {
                    for (i, (encoded, stroke)) in
                        paints.iter_mut().zip(style.strokes.iter()).enumerate()
                    {
                        attach_color_binding(
                            &style.bindings,
                            &format!("strokes.{i}.paint.color"),
                            &self.var_guids,
                            encoded,
                        );
                        attach_paint_bindings(
                            self.doc,
                            &style.bindings,
                            &format!("strokes.{i}.paint"),
                            &stroke.paint,
                            &self.var_guids,
                            encoded,
                        )?;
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
                    !style.hidden_from_publishing,
                );
                let mut encoded = Vec::with_capacity(effects.len());
                for (i, effect) in effects.iter().enumerate() {
                    let mut eff_val = self.encode_effect(effect, None)?;
                    attach_effect_bindings(&style.bindings, i, &self.var_guids, &mut eff_val);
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
                    !style.hidden_from_publishing,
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
                    self.encode_binding_map(&style.bindings, &mut node, false);
                }
                out.push(Value::Object(node));
            }
            if let Some(gid) = parts.grid {
                let grids: Vec<crate::scene::LayoutGrid> =
                    serde_json::from_value(style.value.clone()).map_err(|_| {
                        Error::Unsupported(format!(
                            "FIG export cannot preserve grid style `{}`",
                            style.name
                        ))
                    })?;
                let mut node = self.style_shell(
                    gid,
                    carrier,
                    next_child,
                    &mut style_sort,
                    "FRAME",
                    &style.name,
                    "GRID",
                    !style.hidden_from_publishing,
                );
                node.insert(
                    "layoutGrids".into(),
                    Value::Array(overlay::encode_layout_grids(self.doc, &grids)?),
                );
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
        is_publishable: bool,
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
        node.insert("isPublishable".into(), json!(is_publishable));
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
                || stroke_center_dashes_unrepresentable(stroke)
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
            paints.push(self.encode_paint(&paint, None, None, "designSystem.styles")?);
        }
        if needs_stroke_data {
            node.insert(
                "strokeData".into(),
                encode_stroke_data_entries(strokes, &paints, false)?,
            );
        } else if first.dash_offset != 0. {
            node.insert("dashOffset".into(), json!(first.dash_offset));
        }
        node.insert("strokePaints".into(), Value::Array(paints));
        node.insert("strokeWeight".into(), json!(first.width.max(0.)));
        node.insert("strokeAlign".into(), json!(stroke_align_enum(&first.align)));
        node.insert(
            "strokeCap".into(),
            json!(stroke_cap_enum(&first.cap, first.end_marker)?),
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
                "layoutGrids" => {
                    let Some(gid) = parts.grid else {
                        return Err(Error::Unsupported(format!(
                            "FIG export cannot preserve grid style `{id}`"
                        )));
                    };
                    node.insert("inheritGridStyleID".into(), guid_json(gid));
                    node.insert("styleIdForGrid".into(), json!({ "guid": guid_json(gid) }));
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
            let mut encoded = self.encode_paint(fill, bound, Some(&n.id), "fills")?;
            attach_paint_bindings(
                self.doc,
                &n.bindings,
                &format!("fills.{fi}"),
                fill,
                &self.var_guids,
                &mut encoded,
            )?;
            fill_paints.push(encoded);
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
        note_target: Option<(&str, &str)>,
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
                let (stroke_node, stroke_property) = note_target.unwrap_or((&n.id, "strokes"));
                let mut encoded = self.encode_paint(&sp, bound, Some(stroke_node), stroke_property)?;
                attach_paint_bindings(
                    self.doc,
                    &n.bindings,
                    &format!("strokes.{si}.paint"),
                    &sp,
                    &self.var_guids,
                    &mut encoded,
                )?;
                stroke_paints.push(encoded);
            }
            let first = &n.strokes[0];
            let weights = crate::individual_stroke::weights_for(n, first);
            if n.strokes.iter().any(|st| {
                crate::individual_stroke::weights_for(n, st) != weights
                    || !st.dash_offset.is_finite()
                    || st.dash_offset.abs() > 1e7
                    || stroke_center_dashes_unrepresentable(st)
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
                                crate::stroke::Marker::Bar | crate::stroke::Marker::Square | crate::stroke::Marker::ReversedTriangle | crate::stroke::Marker::OpenCircle | crate::stroke::Marker::OpenSquare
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
                    encode_stroke_data_entries(&n.strokes, &stroke_paints, has_endpoint_styles)?,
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
                )?),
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
        slot_content_def: Option<(u32, u32)>,
    ) -> Result<(), Error> {
        export_checkpoint()?;
        let Some(n) = self.doc.nodes.get(node_id) else {
            return Ok(());
        };
        if n.instance_origin.is_some() {
            return Ok(());
        }
        let gid = self.node_guids[node_id];
        let source_transform_modifiers = fig_transform_modifiers(self.doc, n);
        let is_transform_host = source_transform_modifiers.is_some();
        let inherits_transform_repeat = parent_node
            .is_some_and(|parent| is_fig_source_transform(self.doc, parent))
            && has_fig_node_binding(self.doc, n, "figSourceTransformRepeat");
        let repeat_wrapper_gid = if !is_transform_host
            && !inherits_transform_repeat
            && is_fig_source_repeat(self.doc, n)
            && let Some(rep) = n.repeat.as_deref()
        {
            let wrap_gid = self.alloc_guid(1);
            let mut wrap = Map::new();
            wrap.insert("guid".into(), guid_json(wrap_gid));
            wrap.insert("phase".into(), json!("CREATED"));
            wrap.insert(
                "parentIndex".into(),
                json!({ "guid": guid_json(parent_guid), "position": position_key(pos_idx) }),
            );
            wrap.insert("type".into(), json!("TRANSFORM"));
            wrap.insert("name".into(), json!(n.name));
            wrap.insert("visible".into(), json!(true));
            wrap.insert("opacity".into(), json!(1.0));
            wrap.insert("blendMode".into(), json!("PASS_THROUGH"));
            wrap.insert(
                "size".into(),
                json!({ "x": n.width.max(0.01), "y": n.height.max(0.01) }),
            );
            wrap.insert("transform".into(), matrix_json(Transform::default()));
            wrap.insert("strokeWeight".into(), json!(0.0));
            wrap.insert("strokeAlign".into(), json!("CENTER"));
            wrap.insert("strokeJoin".into(), json!("BEVEL"));
            wrap.insert(
                "transformModifiers".into(),
                Value::Array(vec![encode_repeat_modifier(rep)]),
            );
            out.push(Value::Object(wrap));
            Some(wrap_gid)
        } else {
            None
        };
        let (effective_parent_guid, effective_pos_idx) = match repeat_wrapper_gid {
            Some(wrap_gid) => (wrap_gid, 0usize),
            None => (parent_guid, pos_idx),
        };
        let mut m = Map::new();
        m.insert("guid".into(), guid_json(gid));
        m.insert("phase".into(), json!("CREATED"));
        if let Some(def_gid) = slot_content_def { slots::mark_slot_content(&mut m, def_gid); }
        m.insert(
            "parentIndex".into(),
            json!({ "guid": guid_json(effective_parent_guid), "position": position_key(effective_pos_idx) }),
        );
        if n.component_key.is_some() || enclosing_component.is_some() {
            m.insert("overrideKey".into(), guid_json(gid));
        }

        // A start marker or Square/Bar end marker is represented by endpoint
        // vertex styles, which a compact LINE record cannot carry. Promote
        // marker-bearing lines (both horizontal and diagonal) to an exact VECTOR path.
        let line_needs_vector = !self.legacy_sketch_lines
            && n.kind == "line"
            && ((n.network.as_ref().is_some_and(|net| {
                net.vertices.len() >= 2
                    && !net.edges.is_empty()
                    && net.vertices.iter().any(|vertex| vertex.y.abs() > 1e-6)
            }) || n.height > 0.01)
                || n.strokes.iter().any(|stroke| {
                    !stroke.start_marker.is_none()
                        || matches!(
                            stroke.end_marker,
                            crate::stroke::Marker::Bar
                                | crate::stroke::Marker::Square
                                | crate::stroke::Marker::ReversedTriangle
                                | crate::stroke::Marker::OpenCircle
                                | crate::stroke::Marker::OpenSquare
                        )
                }));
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

        let source_text_path = is_fig_source_text_path(self.doc, n);
        let source_vector_brush = is_fig_source_vector_brush(self.doc, n);
        let fig_type = if is_transform_host {
            "TRANSFORM"
        } else if n.component.is_some() {
            "SYMBOL"
        } else if n.instance.is_some() {
            "INSTANCE"
        } else if n.boolean_operation.is_some() || n.kind == "boolean" {
            "BOOLEAN_OPERATION"
        } else if source_text_path {
            "TEXT_PATH"
        } else if source_vector_brush || line_needs_vector || cut_corner_vector {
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
        if let Some(modifiers) = source_transform_modifiers {
            m.insert("transformModifiers".into(), Value::Array(modifiers));
        }
        let mut exported_name = n.name.clone();
        if let Some(comp) = &n.component
            && parent_node.is_some_and(|p| p.component_set)
            && !comp.variants.is_empty()
        {
            exported_name = fig_variant_order(self.doc, n, &comp.variants)
                .into_iter()
                .filter_map(|key| {
                    comp.variants
                        .get(&key)
                        .map(|value| format!("{key}={value}"))
                })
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
        super::properties::write_proportion_fields(n, &mut m);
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
            self.note_fidelity("group-clip-not-expressible-in-fig", "clip", Some(&n.id));
        }
        if n.component_set {
            m.insert("isStateGroup".into(), json!(true));
        }
        if let Some(status) = n.dev_status.as_deref() {
            // Preserve Figma's Ready for dev / Completed handoff flag across
            // our native .fig round trip.
            m.insert("devStatus".into(), json!(status.to_ascii_uppercase()));
        }
        if let Some(layer) = &n.code_layer { m.insert("codeLayer".into(), json!(layer.source)); }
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
                    self.note_fidelity("compound-nonzero-exported-as-union-in-fig", if n.network.is_some() { "network.fillRule" } else { "booleanOperation" }, Some(&n.id));
                    "UNION"
                }
                BooleanOp::Subtract => "SUBTRACT",
                BooleanOp::Intersect => "INTERSECT",
                BooleanOp::Exclude => "XOR",
                BooleanOp::CompoundEvenodd => {
                    // The native XOR fallback cannot represent contour parity
                    // within one operand. Preserve the local operation separately.
                    m.insert("futureoxCompoundEvenodd".into(), json!(true));
                    self.note_fidelity("compound-evenodd-exported-as-xor-in-fig", if n.network.is_some() { "network.fillRule" } else { "booleanOperation" }, Some(&n.id));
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
                    || n.strokes.iter().any(|stroke| {
                        !stroke.start_marker.is_none()
                            || matches!(
                                stroke.end_marker,
                                crate::stroke::Marker::Bar
                                    | crate::stroke::Marker::Square
                                    | crate::stroke::Marker::ReversedTriangle
                            )
                    })))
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
                let net_blob_id = self.push_blob(encode_network_blob(&net, None, !path.commands.is_empty())?);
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
                if n.network.is_some() {
                    self.retain_network_handles(gid, &n.id, net);
                }
                if let Some(first) = n.strokes.first()
                    && (!first.start_marker.is_none()
                        || matches!(
                            first.end_marker,
                            crate::stroke::Marker::Bar
                                | crate::stroke::Marker::Square
                                | crate::stroke::Marker::ReversedTriangle
                                | crate::stroke::Marker::OpenCircle
                                | crate::stroke::Marker::OpenSquare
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
                    true,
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
                    && n.strokes
                        .iter()
                        .all(|s| s.start_marker.is_none() && s.end_marker.is_none()))
                .then(|| fig_editable_corner_network(vg))
                .flatten();
                let has_fill = !fill_path.commands.is_empty();
                let (net_blob_id, style_table) = if let Some((net, styles, table)) = editable {
                    (self.push_blob(encode_network_blob(net, Some(&styles), has_fill)?), Some(table))
                } else {
                    let net = path_to_stroke_network(&stroke_path);
                    (self.push_blob(encode_network_blob(&net, None, has_fill)?), None)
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
                if has_fill || !stroke_path.commands.is_empty() {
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
            let mut effects = Vec::with_capacity(n.effects.len());
            for (i, effect) in n.effects.iter().enumerate() {
                let mut encoded = self.encode_effect(effect, Some([n.width, n.height]))?;
                attach_effect_bindings(&n.bindings, i, &self.var_guids, &mut encoded);
                effects.push(encoded);
            }
            if !effects.is_empty() {
                m.insert("effects".into(), Value::Array(effects));
            }
            self.retain_effect_flags(gid, &n.id, &n.effects);
        }

        // Layout Grids
        let mut all_grids = Vec::new();
        if let Some(lg) = &n.layout_grid {
            all_grids.push((**lg).clone());
        }
        all_grids.extend(n.layout_grids.iter().cloned());
        if !all_grids.is_empty() {
            m.insert(
                "layoutGrids".into(),
                Value::Array(overlay::encode_layout_grids(self.doc, &all_grids)?),
            );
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
        let preset_note = has_fig_node_untranslated(self.doc, n, "exportSettings")
            || has_fig_node_untranslated(self.doc, n, "导出预设");
        if !n.export_settings.is_empty() {
            let format_fields: Option<Vec<Value>> =
                crate::interop::sketch_binding(self.doc, n, "sketchExportFormatFields")
                    .and_then(|raw| serde_json::from_str(raw).ok());
            let mut preset_options_omitted = preset_note;
            if let Some(list) = format_fields.as_ref() {
                for entry in list {
                    if let Some(fields) = entry.get("fields").and_then(Value::as_object) {
                        if fields.keys().any(|key| {
                            !matches!(
                                key.as_str(),
                                "absoluteSize" | "visibleScaleType" | "useAbsoluteBounds"
                            )
                        }) {
                            preset_options_omitted = true;
                        }
                    }
                }
            }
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
            if preset_options_omitted {
                self.note_fidelity("export-preset-options-not-expressible-in-fig", "exportSettings", Some(&n.id));
            }
        } else if preset_note {
            self.note_fidelity("export-preset-options-not-expressible-in-fig", "exportSettings", Some(&n.id));
        }

        // Spatial 3D effects (scene3d / transform3d / transformOrigin)
        if let Some(sp) = &n.spatial {
            if sp.perspective.is_some() || sp.preserve3d {
                // Native FIG disables perspective with the -1 sentinel. A
                // preserve3d-only frame must not fabricate a hidden 1000px
                // camera that reappears on reimport.
                let (dist, vis, origin) = match sp.perspective {
                    Some(p) => (p.distance, p.visible, p.effective_origin()),
                    None => (-1., false, crate::spatial::Perspective::DEFAULT_ORIGIN),
                };
                m.insert(
                    "scene3d".into(),
                    json!({
                        "perspective": dist,
                        "preserve3d": sp.preserve3d,
                        "visible": vis,
                        "perspectiveOrigin": {
                            "x": { "value": origin[0] * 100., "units": "PERCENT" },
                            "y": { "value": origin[1] * 100., "units": "PERCENT" },
                        },
                    }),
                );
            }
            if let Some(pose) = &sp.pose {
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
        if source_vector_brush && let Some(brush) = n.vector_brush.as_deref() {
            self.encode_vector_brush_fields(n, brush, &mut m)?;
        } else {
            self.encode_fill_fields(n, &mut m)?;
            if !n.strokes.is_empty() || n.dynamic_stroke.is_some() {
                self.encode_stroke_fields(n, &n.id, endpoint_styles.is_some(), &mut m, None)?;
            }
        }
        if matches!(fig_type, "TEXT" | "TEXT_PATH") {
            self.encode_text_fields(n, &mut m)?;
            if source_text_path && let Some(tp) = n.text_path.as_deref() {
                let blob_id = self.push_blob(encode_network_blob(&tp.network, None, true)?);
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
                let t_value = crate::text_path::Baseline::new(tp)
                    .ok()
                    .filter(|b| b.length > 1e-6)
                    .map(|b| (tp.offset / b.length).clamp(0.0, 1.0))
                    .unwrap_or(0.0);
                m.insert(
                    "textPathStart".into(),
                    json!({ "tValue": t_value, "forward": !tp.reverse }),
                );
            }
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
                    fallback = comp.properties.to_map();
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
                    m.insert("isSlot".into(), json!(true));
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
            // Official Figma draws instance text from symbolOverrides. A
            // component text property that was never copied onto the child
            // stays on componentPropAssignments and comes back as the master
            // string. Explicit child text still wins.
            let mut export_overrides = inst.overrides.clone();
            if let Some((path, fills)) =
                tint::simple_legacy_tint_override(self.doc, n, &export_overrides)
            {
                export_overrides
                    .entry(path)
                    .or_default()
                    .insert("fills".into(), fills);
                // The tint is paint on the child, not a rectangular instance fill.
                m.insert("fillPaints".into(), json!([]));
            } else if n
                .fills
                .iter()
                .any(|fill| fill.id == crate::interop::SKETCH_INSTANCE_TINT)
            {
                self.note_fidelity("sketch-instance-tint-omitted-in-fig", "fills", Some(&n.id));
            }
            // Match kernel precedence: placement binding wins over $root.
            let mut component_aliases = BTreeMap::<String, String>::new();
            if let Some(bindings) = inst
                .overrides
                .get("$root")
                .and_then(|fields| fields.get("bindings"))
                .and_then(Value::as_object)
            {
                for (path, id) in bindings {
                    if let (Some(property), Some(variable)) =
                        (path.strip_prefix("componentOverrides."), id.as_str())
                    {
                        component_aliases.insert(property.to_owned(), variable.to_owned());
                    }
                }
            }
            for (path, variable) in &n.bindings {
                if let Some(property) = path.strip_prefix("componentOverrides.") {
                    component_aliases.insert(property.to_owned(), variable.clone());
                }
            }
            // These root aliases are represented by componentPropAssignments,
            // not symbolOverrides. Leave any unrelated binding fields intact
            // so the ordinary strict override validator still rejects loss.
            if let Some(fields) = export_overrides.get_mut("$root") {
                if let Some(bindings) = fields.get_mut("bindings").and_then(Value::as_object_mut) {
                    bindings.retain(|path, _| {
                        !path
                            .strip_prefix("componentOverrides.")
                            .is_some_and(|property| component_aliases.contains_key(property))
                    });
                    if bindings.is_empty() {
                        fields.remove("bindings");
                    }
                }
                if fields.is_empty() {
                    export_overrides.remove("$root");
                }
            }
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
                            self.note_fidelity("sketch-instance-tint-omitted-in-fig", "fills", Some(&n.id));
                        }
                        fields.insert("fills".into(), json!(paints));
                    }
                }
            }
            if !inst.property_values.is_empty()
                && let Some(Some(properties)) =
                    self.component_properties.get(inst.component_id.as_str())
            {
                // A generated static child text override would shadow a live
                // property alias when the imported instance changes mode.
                let literal_values;
                let values = if component_aliases.is_empty() {
                    &inst.property_values
                } else {
                    literal_values = inst
                        .property_values
                        .iter()
                        .filter(|(id, _)| !component_aliases.contains_key(*id))
                        .map(|(id, value)| (id.clone(), value.clone()))
                        .collect();
                    &literal_values
                };
                for (path, fields) in crate::components::property_text_export_overrides_with(
                    properties,
                    values,
                    &inst.overrides,
                    |key| self.template_layer_text(&inst.component_id, key),
                ) {
                    export_overrides.entry(path).or_default().extend(fields);
                }
            }
            let overrides =
                self.encode_instance_overrides(&inst.component_id, &export_overrides, parent_node, &n.id)?;
            m.insert(
                "symbolData".into(),
                json!({
                    "symbolID": guid_json(sym_gid),
                    "symbolOverrides": overrides,
                }),
            );
            if (!inst.property_values.is_empty() || !component_aliases.is_empty() || !inst.slot_contents.is_empty())
                && let Some(comp_node) = self.doc.nodes.get(&inst.component_id)
                && let Some(comp) = &comp_node.component
            {
                let fallback;
                let effective = match self.component_properties.get(inst.component_id.as_str()) {
                    Some(Some(properties)) => properties,
                    _ => {
                        fallback = comp.properties.to_map();
                        &fallback
                    }
                };
                let mut assigns = Vec::new();
                let property_ids: BTreeSet<_> = inst
                    .property_values
                    .keys()
                    .chain(component_aliases.keys())
                    .collect();
                for prop_id in property_ids {
                    if let (Some(prop), Some(&p_gid)) = (
                        effective.get(prop_id),
                        self.prop_guids
                            .get(&(inst.component_id.clone(), prop_id.clone())),
                    ) {
                        let val = inst
                            .property_values
                            .get(prop_id)
                            .unwrap_or(&prop.default_value);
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
                        let mut assignment = json!({ "defID": guid_json(p_gid), "value": cval });
                        if let Some(variable) = component_aliases.get(prop_id) {
                            let resolved = match prop.kind {
                                PropertyKind::Text => "STRING",
                                PropertyKind::Boolean => "BOOLEAN",
                                _ => {
                                    return Err(Error::Unsupported(format!(
                                        "FIG cannot preserve component property alias {prop_id}"
                                    )));
                                }
                            };
                            let guid = self.var_guids.get(variable).ok_or_else(|| {
                                Error::Unsupported(format!(
                                    "FIG cannot preserve unknown component property alias {prop_id}"
                                ))
                            })?;
                            assignment["varValue"] = json!({
                                "dataType": "ALIAS", "resolvedDataType": resolved,
                                "value": { "alias": { "guid": guid_json(*guid) } },
                            });
                        }
                        assigns.push(assignment);
                    } else if component_aliases.contains_key(prop_id) {
                        return Err(Error::Unsupported(format!(
                            "FIG cannot preserve component property alias {prop_id}"
                        )));
                    }
                }
                if !assigns.is_empty() {
                    m.insert("componentPropAssignments".into(), Value::Array(assigns));
                }
                slots::append_slot_assignments(self, &mut m, &inst.component_id, &inst.slot_contents)?;
            }
        }
        // Variable Consumption Map (`bindings`) and explicit collection modes
        self.encode_variable_bindings(n, &mut m);
        self.encode_variable_modes(n, &mut m);
        if has_unrepresentable_paint_binding(n) {
            self.note_fidelity("paint-variable-binding-not-expressible-in-fig", "bindings", Some(&n.id));
        }
        if let Some(derived) = self.overlay_frame_settings.get(node_id) {
            m.extend(derived.clone());
        } else if let Some(settings) = crate::interop::sketch_binding(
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
        if let Some(point) = self.prototype_starting_points.get(node_id) {
            m.insert("prototypeStartingPoint".into(), point.clone());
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
        if n.instance.is_some() { slots::encode_instance_slot_children(self, gid, n, out)?; } else {
            // Walk the authored child ids in place; a reversed flow only changes
            // the emission order, not the child index the encoder receives.
            let reversed = n
                .layout
                .as_ref()
                .is_some_and(|l| l.mode != Flow::None && l.reverses_flow());
            let count = n.children.len();
            for ci in 0..count {
                let child_id = &n.children[if reversed { count - 1 - ci } else { ci }];
                self.encode_node_tree(child_id, gid, ci, Some(n), active_comp, out, None)?;
            }
        }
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
            if l.reverses_flow() {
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
                    // alignment cannot survive; name it unless
                    // `stackCounterAlignItems` already writes the same value.
                    if let Some(alignment) = l.align_content.or(l.sketch_wrap_alignment)
                        && !super::properties::wrap_line_alignment_representable(l, alignment)
                    {
                        self.note_fidelity("stack-line-group-alignment-not-expressible-in-fig", "layout", Some(node_id));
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
                    let row_count = crate::layout::grid_placed_row_count(self.doc, node_id);
                    let row_tracks: Vec<GridTrack> = (0..row_count)
                        .map(|r| {
                            l.grid_rows.get(r).copied().unwrap_or(if l.fill_rows {
                                GridTrack::Flex { value: 1.0 }
                            } else {
                                GridTrack::Hug
                            })
                        })
                        .collect();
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
                        let h_align = if s.width == SizeMode::Fill
                            || s.justify_self == Some(Align::Stretch)
                        {
                            "STRETCH"
                        } else {
                            grid_child_align_enum(s.justify_self)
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
        let grid = n.layout.as_ref().is_some_and(|l| l.mode == Flow::Grid);
        self.encode_binding_map(&n.bindings, m, grid);
    }

    fn encode_binding_map(
        &self,
        bindings: &BTreeMap<String, String>,
        m: &mut Map<String, Value>,
        grid: bool,
    ) {
        if bindings.is_empty() {
            return;
        }
        let mut entries = Vec::new();
        let mut variant_values = Vec::new();
        for (prop, var_id) in bindings {
            let Some(&vgid) = self.var_guids.get(var_id) else {
                continue;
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
                    "timing" => "TIMING",
                    "easing" => "EASING",
                    _ => "FLOAT",
                })
                .unwrap_or("FLOAT");
            if let Some(axis) = crate::design_system::component_variant_path(prop) {
                if matches!(resolved_type, "BOOLEAN" | "STRING" | "FLOAT") {
                    variant_values.push(json!({
                        "key": axis,
                        "value": {
                            "dataType": "ALIAS",
                            "resolvedDataType": resolved_type,
                            "value": { "alias": { "guid": guid_json(vgid) } },
                        },
                    }));
                }
                continue;
            }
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
                "layout.gap" if grid => "GRID_COLUMN_GAP",
                "layout.gap" => "STACK_SPACING",
                "layout.lineGap" if grid => "GRID_ROW_GAP",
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
        if !variant_values.is_empty() {
            let argument = json!({
                "dataType": "MAP",
                "resolvedDataType": "MAP",
                "value": { "mapValue": { "values": variant_values } },
            });
            let expression = json!({
                "expressionFunction": "RESOLVE_VARIANT",
                "expressionArguments": [argument],
            });
            entries.push(json!({
                "variableField": "VARIANT_PROPERTIES",
                "variableData": {
                    "dataType": "EXPRESSION",
                    "resolvedDataType": "STRING",
                    "value": { "expressionValue": expression },
                },
            }));
        }
        if !entries.is_empty() {
            m.insert(
                "variableConsumptionMap".into(),
                json!({ "entries": entries }),
            );
        }
    }

    fn encode_variable_modes(&self, n: &Node, m: &mut Map<String, Value>) {
        self.encode_variable_modes_map(&n.variable_modes, m);
    }

    fn encode_variable_modes_map(
        &self,
        modes: &BTreeMap<String, String>,
        m: &mut Map<String, Value>,
    ) {
        if modes.is_empty() {
            return;
        }
        let mut entries = Vec::new();
        for (col_id, mode_name) in modes {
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
    let sets = crate::components::component_set_index(doc);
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
            let owner = sets.get(component_id.as_str()).copied();
            let root = owner.filter(|set| !retained.contains(set.id.as_str()));
            let root = root.map_or(component_id.as_str(), |set| set.id.as_str());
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

mod page_scope;

/// Encode an authored Futureox [`Document`] into a native `.fig` ZIP archive.
pub fn export_fig(doc: &Document) -> Result<Vec<u8>, Error> {
    archive_fig(encode_canvas(doc)?, None)
}

pub(crate) fn export_fig_owned(
    doc: Document,
    page_id: Option<&str>,
    preview_font: Option<&[u8]>,
) -> Result<(Vec<u8>, BTreeSet<String>, BTreeSet<String>), Error> {
    attribution::export_fig_report_owned(doc, page_id, preview_font)
        .map(|(bytes, omitted, notes, _)| (bytes, omitted, notes))
}

fn finish_fig_owned(
    scoped: Document,
    preview_font: Option<&[u8]>,
    needs_validation: bool,
) -> Result<(Vec<u8>, BTreeSet<String>, BTreeSet<String>, BTreeSet<attribution::AffectedNote>), Error> {
    // Finish all authoritative fields and image bytes before handing the
    // disposable, scoped document to the navigation renderer.
    let mut data = encode_canvas_checked(&scoped, needs_validation)?;
    export_checkpoint()?;
    let omitted_preset_formats = std::mem::take(&mut data.omitted_preset_formats);
    let fidelity_notes = std::mem::take(&mut data.fidelity_notes);
    let fidelity_affected = std::mem::take(&mut data.fidelity_affected);
    let thumbnail = preview_font.and_then(|font| page_thumbnail(scoped, font));
    Ok((archive_fig(data, thumbnail.as_ref())?, omitted_preset_formats, fidelity_notes, fidelity_affected))
}

mod override_path;

mod source_metadata;
use source_metadata::{has_fig_node_binding, has_fig_node_untranslated, is_fig_source_doc};

pub(super) fn is_fig_source_vector_brush(_doc: &Document, node: &Node) -> bool {
    draw_features::vector_brush_exportable(node)
}

mod draw_features;
mod repeat_modifier;
mod transform_repeat;
use repeat_modifier::encode_repeat_modifier;
use transform_repeat::*;

/// Encode an explicit compatibility `.fig` copy. Returns the archive, preset
/// formats, fidelity notes and discarded-feature notes, in that order.
pub(crate) fn export_fig_relaxed_owned(
    doc: Document,
    page_id: Option<&str>,
    preview_font: Option<&[u8]>,
) -> Result<(Vec<u8>, BTreeSet<String>, BTreeSet<String>, BTreeSet<String>), Error> {
    attribution::export_fig_relaxed_report_owned(doc, page_id, preview_font)
        .map(|(bytes, omitted, notes, discarded, _)| (bytes, omitted, notes, discarded))
}

struct FigFiles {
    canvas: Vec<u8>,
    images: BTreeMap<String, Vec<u8>>,
    name: String,
    omitted_preset_formats: BTreeSet<String>,
    fidelity_notes: BTreeSet<String>,
    fidelity_affected: BTreeSet<attribution::AffectedNote>,
    retained_line_box_baselines: BTreeMap<String, String>,
    retained_font_sources: BTreeMap<String, Value>,
    retention: retention::ExportRetention,
}

mod mask_scope;
use mask_scope::{fig_hidden_sketch_outline, has_active_mask_break};

fn export_checkpoint() -> Result<(), Error> {
    crate::render_cancellation::checkpoint()
        .map_err(|_| unsupported("FIG export cancelled".into()))
}

fn encode_canvas(doc: &Document) -> Result<FigFiles, Error> {
    encode_canvas_checked(doc, true)
}

mod canvas;
use canvas::encode_canvas_checked;

mod archive;
use archive::{archive_fig, page_thumbnail};
