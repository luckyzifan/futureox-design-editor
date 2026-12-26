use super::*;

/// Native Sketch detach oracle (100→200): bit 4 flexes leading margin,
/// bit 2 flexes size, bit 1 flexes trailing margin. Bits 3 and 6 pin one edge
/// (start or end) while scaling size with the parent; `sketchLegacyConstraints`
/// retains the 6-bit mask for proportional extent solving and lossless export.
pub(super) fn constraint_anchor(bits: u64) -> crate::layout::Anchor {
    match bits {
        1 | 3 => crate::layout::Anchor::Start,
        2 => crate::layout::Anchor::Stretch,
        4 | 6 => crate::layout::Anchor::End,
        _ => crate::layout::Anchor::Scale,
    }
}

pub(super) fn sketch_pin_anchor(code: u64) -> Option<crate::layout::Anchor> {
    use crate::layout::Anchor;
    match code {
        1 => Some(Anchor::Start),
        4 => Some(Anchor::End),
        5 => Some(Anchor::Stretch),
        _ => None,
    }
}

pub(super) const SKETCH_TRIM_EXPORT: &str = "sketchTrimTransparentPixels";
pub(super) const SKETCH_FADE: &str = "sketchSourceFade";
pub(crate) const FADE_WARNING: &str = "Sketch Fade is preserved in .sketch files but unavailable in this canvas, inspector and image exports.";

pub(super) fn sketch_fade(style: &Value) -> Option<Value> {
    let context = style.get("contextSettings")?;
    let gradient = context.get("gradient").filter(|v| v.is_object())?;
    Some(
        json!({"isProgressive": context.get("isProgressive").is_some_and(sketch_flag), "gradient": gradient}),
    )
}

// Sketch's progressive outline mask reads the ramp in place of the flat
// opacity slider. Keep the inactive slider for native saves. Authored uniform
// opacity on a Futureox document is still applied after the ramp.
pub(super) fn import_mask_fade_slider(node: &mut Node, own: bool, info: &Value) {
    if !crate::sketch_fade::active(node) || !(0.0..1.0).contains(&node.opacity) {
        return;
    }
    if own && info.get("inactiveFadeSlider").and_then(Value::as_f64) != Some(node.opacity) {
        return;
    }
    let Some(raw) = node.bindings.get_mut(SKETCH_FADE) else {
        return;
    };
    let Ok(mut fade) = serde_json::from_str::<Value>(raw) else {
        return;
    };
    if let Some(source) = fade.as_object_mut() {
        source.insert("inactiveOpacity".into(), json!(node.opacity));
        *raw = fade.to_string();
        node.opacity = 1.0;
    }
}

pub(super) fn inactive_fade_slider(node: &Node, source: &Value) -> Option<f64> {
    if !node.mask
        || node.mask_type.as_deref() != Some("shape")
        || node.opacity != 1.0
        || !crate::sketch_fade::active(node)
    {
        return None;
    }
    source
        .get("inactiveOpacity")?
        .as_f64()
        .filter(|v| (0.0..1.0).contains(v))
}

pub(super) fn restore_fade(context: &mut Value, fade: &Value) {
    if let Some(gradient) = fade.get("gradient").filter(|v| v.is_object()) {
        context["gradient"] = gradient.clone();
        context["isProgressive"] = json!(fade.get("isProgressive").is_some_and(sketch_flag));
    }
}
pub(super) const SKETCH_RESPONSIVE_MASTER: &str = "sketchResponsiveSymbolMaster";
pub(super) fn bool_at(v: &Value, key: &str) -> bool {
    sketch_bool(v.get(key)).unwrap_or(false)
}

/// 22-sketch-json-dictionary.md §1 import side: the archived point type is the author's explicit
/// handle constraint, independent of the current tangent shape. `0` (None) and
/// any unknown code carry no constraint the kernel can express, so they stay
/// unclaimed and the geometry alone keeps deciding.
pub(super) fn sketch_curve_mode(value: Option<&Value>) -> Option<crate::scene::CurveMode> {
    match value?.as_i64()? {
        1 => Some(crate::scene::CurveMode::Straight),
        2 => Some(crate::scene::CurveMode::Mirrored),
        3 => Some(crate::scene::CurveMode::Asymmetric),
        4 => Some(crate::scene::CurveMode::Independent),
        _ => None,
    }
}

/// Figma Desktop paints a Sketch artboard from `hasBackgroundColor` and
/// `backgroundColor`, and does not take the frame fill from `style.fills`.
/// Official Sketch does paint `style.fills`. Copying the first visible normal
/// solid into the background fields keeps both readers on the same color.
/// The marker records that the background is that copy, so a matching style
/// fill is not inserted again when this archive is opened here.
pub(super) const SKETCH_FRAME_BACKGROUND_MIRROR: &str = "sketchFrameBackgroundMirrored";

pub(super) fn sketch_artboard_style_background(fill: Option<&Value>) -> Option<Value> {
    let fill = fill?;
    if fill.get("image").is_some()
        || fill.get("fillType").and_then(Value::as_u64).unwrap_or(0) != 0
        || fill
            .get("layeringType")
            .and_then(Value::as_u64)
            .unwrap_or(0)
            != 0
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

pub(super) fn sketch_first_enabled_artboard_background(style: Option<&Value>) -> Option<Value> {
    let fills = style?.get("fills")?.as_array()?;
    let first_enabled = fills.iter().find(|fill| bool_at(fill, "isEnabled"))?;
    sketch_artboard_style_background(Some(first_enabled))
}

/// True when every style fill is a prototype overlay backdrop. Older exports
/// mirrored that backdrop into `hasBackgroundColor`, so import must not turn it
/// back into an ordinary solid frame fill.
pub(super) fn sketch_fills_only_backdrop(style: Option<&Value>) -> bool {
    let Some(fills) = style
        .and_then(|style| style.get("fills"))
        .and_then(Value::as_array)
    else {
        return false;
    };
    !fills.is_empty()
        && fills.iter().all(|fill| {
            fill.get("layeringType")
                .and_then(Value::as_u64)
                .is_some_and(|kind| kind == 2)
        })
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
    sketch_first_enabled_artboard_background(layer.get("style")).as_ref() == Some(background)
}
/// Sketch stores side *insets* relative to the border thickness. These
/// belong to the border, unlike Figma's one set of weights for the layer.
pub(super) const SKETCH_SIDE_INSETS: [&str; 4] =
    ["topInset", "rightInset", "bottomInset", "leftInset"];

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

pub(super) fn write_sketch_sides(border: &mut Value, weights: [f64; 4], width: f64) {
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

pub(super) fn has_mixed_corner_styles(node: &Node) -> bool {
    use crate::scene::CornerStyle::Rounded;
    node.corner_styles.as_ref().is_some_and(|s| {
        let first = s[0].unwrap_or(Rounded);
        s[1..].iter().any(|c| c.unwrap_or(Rounded) != first)
    })
}

pub(super) fn sketch_corner_code(node: &Node, point: bool) -> u8 {
    use crate::scene::CornerStyle::*;
    let uniform_per_corner = node.corner_styles.as_ref().and_then(|s| {
        if s.iter().all(Option::is_none) {
            return None;
        }
        let first = s[0].unwrap_or(Rounded);
        s[1..]
            .iter()
            .all(|c| c.unwrap_or(Rounded) == first)
            .then_some(first)
    });
    match node.corner_style.or(uniform_per_corner) {
        Some(Angled) => 2,
        Some(InsideSquare) => 3,
        Some(InsideArc) if point => 1,
        Some(InsideArc) => 4,
        Some(Rounded) => 0,
        None => u8::from(!point && node.smoothing > 0.),
    }
}

pub(crate) fn restore_container_corner_styles(node: &mut Node, user_ns: &Value) {
    if node.kind == "rectangle" || node.corner_styles.is_some() {
        return;
    }
    let Some(saved) = user_ns.get("cornerStyles").and_then(Value::as_object) else {
        return;
    };
    let Some(radii) = saved
        .get("radii")
        .and_then(|v| serde_json::from_value::<[f64; 4]>(v.clone()).ok())
    else {
        return;
    };
    if radii != node.radii {
        return;
    }
    if let Some(styles) = saved.get("styles").and_then(|v| {
        serde_json::from_value::<[Option<crate::scene::CornerStyle>; 4]>(v.clone()).ok()
    }) {
        node.corner_styles = Some(Box::new(styles));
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
                    && points
                        .iter()
                        .all(|point| point["cornerRadius"].as_f64() == Some(radius))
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
            node.bindings.insert(
                crate::sketch_round::IMPLICIT_RECEIPT.into(),
                node.radii[0].to_string(),
            );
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

pub(super) fn export_sketch_radius(radius: f64) -> f64 {
    if radius == MAX_SKETCH_RADIUS {
        f64::from(f32::MAX)
    } else {
        radius
    }
}

pub(super) fn sketch_corner_list(radii: [f64; 4]) -> Vec<f64> {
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
pub(super) fn sketch_container_radii(corners: &Value) -> Option<[f64; 4]> {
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
pub(super) fn sketch_corner_receipt(corners: &Value) -> Value {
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
pub(super) fn sketch_smoothing_rejected(kind: &str, smoothing: f64) -> bool {
    smoothing != 0.
        && match kind {
            "rectangle" | "rect" => (smoothing - 0.6).abs() >= 1e-6,
            "section" | "slice" => true,
            _ => false,
        }
}

pub(super) fn sketch_flag(value: &Value) -> bool {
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

/// Official Sketch `startMarkerType` / `endMarkerType` enum → kernel stroke marker (#4654):
/// 0=None, 1=OpenArrow, 2=FilledArrow, 3=Line(T-bar), 4=OpenCircle, 5=FilledCircle,
/// 6=OpenSquare, 7=FilledSquare. Open circle/square variants are native kernel markers.
pub(crate) fn marker_of(code: i64, lossy: &mut Vec<String>) -> crate::stroke::Marker {
    use crate::stroke::Marker;
    match code {
        0 => Marker::None,
        1 => Marker::Arrow,
        2 => Marker::Triangle,
        3 => Marker::Bar,
        4 => Marker::OpenCircle,
        5 => Marker::Circle,
        6 => Marker::OpenSquare,
        7 => Marker::Square,
        other => {
            note_lossy(lossy, &format!("marker-type-{other}-unsupported"));
            Marker::None
        }
    }
}

/// Kernel stroke marker → official Sketch `startMarkerType` / `endMarkerType` code (#4654).
pub(super) fn marker_code(marker: crate::stroke::Marker, lossy: &mut Vec<String>) -> i64 {
    use crate::stroke::Marker;
    match marker {
        Marker::None => 0,
        Marker::Arrow => 1,
        Marker::Triangle => 2,
        Marker::ReversedTriangle => {
            note_lossy(lossy, "marker-reversed-triangle->filled-arrow");
            2
        }
        Marker::Bar => 3,
        Marker::OpenCircle => 4,
        Marker::Circle => 5,
        Marker::OpenSquare => 6,
        Marker::Square => 7,
        Marker::Diamond => {
            note_lossy(lossy, "marker-diamond-not-expressible");
            0
        }
    }
}

pub(super) fn sketch_css_color(color: &Value, space: ColorSpace, alpha: f64) -> String {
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
pub(super) fn adaptable_is_adaptable(color: &Value) -> bool {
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
/// (`sketchSwatchID.<slot>`, 05-style.md §3 swatchID link).
pub(super) fn adaptable_collect_color(out: &mut Vec<(String, String)>, slot: &str, color: &Value) {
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
fn is_inline_inner_shadow(part: &Value) -> bool {
    part.get("isInnerShadow")
        .and_then(|v| v.as_bool().or_else(|| v.as_u64().map(|n| n != 0)))
        .unwrap_or(false)
        || part.get("_class").and_then(Value::as_str) == Some("innerShadow")
}

pub(super) fn adaptable_collect_style(style: &Value, out: &mut Vec<(String, String)>) {
    for (array, prefix) in [("fills", "fill"), ("borders", "border")] {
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
    // Sketch 2026 keeps inline inner shadows in `shadows[]`; older archives
    // use `innerShadows[]`. Collect both under the model's inner-shadow order
    // so exporter index alignment is stable when the modern dual-write appends
    // inner shadows after outer shadows. Prefer inline inline data like import.
    if let Some(parts) = style.get("shadows").and_then(Value::as_array) {
        let inline_inners = parts.iter().any(is_inline_inner_shadow);
        let mut outer = 0usize;
        let mut inner = 0usize;
        for part in parts {
            if is_inline_inner_shadow(part) {
                if let Some(color) = part.get("color") {
                    adaptable_collect_color(out, &format!("innerShadow.{inner}"), color);
                }
                inner += 1;
            } else {
                if let Some(color) = part.get("color") {
                    adaptable_collect_color(out, &format!("shadow.{outer}"), color);
                }
                outer += 1;
            }
        }
        if inline_inners {
            return;
        }
    }
    if let Some(parts) = style.get("innerShadows").and_then(Value::as_array) {
        for (i, part) in parts.iter().enumerate() {
            if let Some(color) = part.get("color") {
                adaptable_collect_color(out, &format!("innerShadow.{i}"), color);
            }
        }
    }
}

/// Locate the color dict addressed by a slot inside an exported style dict.
pub(super) fn adaptable_slot_in_style<'a>(
    style: &'a mut Value,
    slot: &str,
) -> Option<&'a mut Value> {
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
pub(super) fn adaptable_slot_in_layer<'a>(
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

fn inner_shadow_slot_index(slot: &str) -> Option<usize> {
    let mut parts = slot.split('.');
    (parts.next() == Some("innerShadow"))
        .then(|| parts.next()?.parse::<usize>().ok())
        .flatten()
}

fn inline_inner_shadow_index(style: &Value, inner: usize) -> Option<usize> {
    style
        .get("shadows")?
        .as_array()?
        .iter()
        .enumerate()
        .filter(|(_, part)| is_inline_inner_shadow(part))
        .nth(inner)
        .map(|(index, _)| index)
}

/// Apply one native color payload to every native slot a model slot owns.
/// Inner shadows are dual-written to modern `shadows[]` and legacy
/// `innerShadows[]`, so both representations receive the same swatch/adaptable
/// payload and stay index-aligned with the model's inner-shadow order.
pub(super) fn adaptable_apply_style_slot(
    style: &mut Value,
    slot: &str,
    mut apply: impl FnMut(&mut Value),
) {
    if let Some(target) = adaptable_slot_in_style(style, slot) {
        apply(target);
    }
    if let Some(inner) = inner_shadow_slot_index(slot)
        && let Some(index) = inline_inner_shadow_index(style, inner)
        && let Some(target) = style
            .get_mut("shadows")
            .and_then(|shadows| shadows.get_mut(index))
            .and_then(|part| part.get_mut("color"))
    {
        apply(target);
    }
}

pub(super) fn adaptable_apply_layer_slot(
    layer: &mut Map<String, Value>,
    slot: &str,
    mut apply: impl FnMut(&mut Value),
) {
    match slot.split('.').next() {
        Some("background") => {
            if let Some(target) = layer.get_mut("backgroundColor") {
                apply(target);
            }
        }
        Some("run") => {
            if let Some(target) = adaptable_slot_in_layer(layer, slot) {
                apply(target);
            }
        }
        _ => {
            if let Some(style) = layer.get_mut("style") {
                adaptable_apply_style_slot(style, slot, apply);
            }
        }
    }
}

pub(super) fn adaptable_model(node: &Node, slot: &str) -> Option<Value> {
    let mut parts = slot.split('.');
    let kind = parts.next()?;
    if kind == "background" {
        return Some(json!(node.fills.first()?));
    }
    let i: usize = parts.next()?.parse().ok()?;
    if parts.next() == Some("stop") {
        let stop: usize = parts.next()?.parse().ok()?;
        if parts.next().is_some() {
            return None;
        }
        return match kind {
            "fill" => Some(json!(node.fills.get(i)?.stops.get(stop)?)),
            "border" => Some(json!(node.strokes.get(i)?.paint.stops.get(stop)?)),
            _ => None,
        };
    }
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

pub(super) fn adaptable_capture(node: &mut Node) {
    let entries: Vec<_> = node
        .bindings
        .keys()
        .filter_map(|key| {
            let slot = key.strip_prefix("sketchAdaptableColor.").or_else(|| {
                key.strip_prefix("sketchSwatchID.")
                    .filter(|slot| slot.contains(".stop."))
            })?;
            Some((
                format!("sketchColorModel.{slot}"),
                adaptable_model(node, slot)?.to_string(),
            ))
        })
        .collect();
    node.bindings.extend(entries);
}

fn same_stop_value(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => {
            x == y || x.as_f64().zip(y.as_f64()).is_some_and(|(x, y)| x == y)
        }
        (Value::Object(x), Value::Object(y)) => {
            x.len() == y.len()
                && x.iter().all(|(key, value)| {
                    y.get(key)
                        .is_some_and(|other| same_stop_value(value, other))
                })
        }
        _ => a == b,
    }
}

/// Resolve a recorded slot against the live node. Gradient-stop slots are
/// anchored to the imported stop identity (its captured model) so reordering,
/// flipping or deleting stops cannot paste a native swatch/adaptable payload
/// onto a different stop. Stale or ambiguous deleted-stop receipts return
/// `None` instead of writing by raw index.
pub(super) fn adaptable_live_slot(node: &Node, slot: &str) -> Option<String> {
    let mut parts = slot.split('.');
    let kind = parts.next()?;
    let Some(paint_index) = parts.next() else {
        // `background` and other single-segment slots are not paint-indexed.
        return Some(slot.to_owned());
    };
    let paint_index = paint_index.parse::<usize>().ok()?;
    if parts.next() != Some("stop") {
        return Some(slot.to_owned());
    }
    let recorded_stop = parts.next()?.parse::<usize>().ok()?;
    if parts.next().is_some() {
        return None;
    }
    let paint = match kind {
        "fill" => node.fills.get(paint_index)?,
        "border" => &node.strokes.get(paint_index)?.paint,
        _ => return None,
    };
    let Some(model) = node
        .bindings
        .get(&format!("sketchColorModel.{slot}"))
        .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
    else {
        return (recorded_stop < paint.stops.len()).then(|| slot.to_owned());
    };
    let mut matches = paint
        .stops
        .iter()
        .enumerate()
        .filter(|(_, stop)| same_stop_value(&json!(stop), &model));
    let (first, second) = (matches.next(), matches.next());
    let Some((index, _)) = first else {
        return None;
    };
    // Identical stops are indistinguishable; keep the original index if it is
    // still one of the matches, otherwise fail closed rather than guess.
    if second.is_some() {
        if paint
            .stops
            .get(recorded_stop)
            .is_some_and(|stop| same_stop_value(&json!(stop), &model))
        {
            return Some(slot.to_owned());
        }
        return None;
    }
    Some(format!("{kind}.{paint_index}.stop.{index}"))
}

pub(super) fn adaptable_unchanged(node: &Node, slot: &str) -> bool {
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
pub(super) fn adaptable_apply_layer(layer: &mut Map<String, Value>, node: &Node) {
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
                    let live = adaptable_live_slot(node, slot);
                    let is_stop = slot.contains(".stop.");
                    if let Some(live) = live
                        && (is_stop || adaptable_unchanged(node, &live))
                        && let Ok(value) = serde_json::from_str::<Value>(raw)
                    {
                        let fill = slot
                            .strip_prefix("fill.")
                            .and_then(|i| i.parse::<usize>().ok())
                            .and_then(|i| node.fills.get(i))
                            .filter(|paint| paint.kind == "solid")
                            .filter(|_| !slot.contains(".stop."));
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
                        adaptable_apply_layer_slot(layer, &live, |target| {
                            *target = value.clone();
                        });
                    }
                }
            }
        } else if let Some(slot) = key.strip_prefix("sketchSwatchID.") {
            if let Some(live) = adaptable_live_slot(node, slot) {
                adaptable_apply_layer_slot(layer, &live, |target| {
                    if let Some(object) = target.as_object_mut() {
                        object.insert("swatchID".into(), json!(raw));
                    }
                });
            }
        }
    }
}

pub(super) fn scale_adaptable_alpha(color: &mut Value, factor: f64) {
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
pub(super) fn blend_code(blend: &str) -> u64 {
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
        "linear-dodge" | "plus-lighter" => 17,
        _ => 0,
    }
}

pub(super) fn blend_from_code(code: u64) -> String {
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
        16 => "plus-darker",
        17 => "plus-lighter",
        _ => "normal",
    }
    .into()
}

pub(crate) fn blend_of(style: &Value) -> (f64, String) {
    let ctx = style.get("contextSettings").unwrap_or(&Value::Null);
    let opacity = ctx.get("opacity").and_then(Value::as_f64).unwrap_or(1.);
    let blend = match ctx.get("blendMode") {
        Some(Value::Number(n)) => blend_from_code(n.as_u64().unwrap_or(0)),
        Some(Value::String(s)) => s.to_lowercase(),
        _ => "normal".into(),
    };
    (opacity, blend)
}

pub(crate) fn context_settings_overridden(definition: &Value, opacity: f64, blend: &str) -> bool {
    if definition.get("contextSettings").is_none() {
        return false;
    }
    let (def_opacity, def_blend) = blend_of(definition);
    (def_opacity - opacity).abs() > 1e-6 || def_blend != blend
}

pub(super) fn solid_paint(
    color: &Value,
    base_opacity: f64,
    blend: &str,
    space: ColorSpace,
) -> Paint {
    let mut paint = blank_paint("solid");
    paint.color = gradient_stop_color(color, space);
    paint.opacity = base_opacity;
    paint.blend = blend.into();
    paint
}

/// Parse Sketch's `clippingMask` crop rectangle `"{{x, y}, {w, h}}"` in
/// normalized image coordinates.
pub(super) fn sketch_bitmap_clipping_mask(layer: &Value) -> Option<[f64; 4]> {
    match layer.get("clippingMask") {
        Some(Value::String(mask)) if mask.len() <= 80 => {
            let values = mask
                .split(|c: char| c == '{' || c == '}' || c == ',')
                .map(str::trim)
                .filter(|v| !v.is_empty())
                .map(str::parse::<f64>)
                .collect::<std::result::Result<Vec<_>, _>>()
                .ok()?;
            if values.len() == 4 && values.iter().all(|v| v.is_finite()) {
                Some([values[0], values[1], values[2], values[3]])
            } else {
                None
            }
        }
        _ => None,
    }
}

/// A plain bitmap is drawn into its whole layer frame when `clippingMask` is
/// absent or the identity rectangle `{{0, 0}, {1, 1}}`.
pub(super) fn sketch_bitmap_uses_full_image(layer: &Value) -> bool {
    match layer.get("clippingMask") {
        None | Some(Value::Null) => true,
        _ => sketch_bitmap_clipping_mask(layer) == Some([0., 0., 1., 1.]),
    }
}

/// Convert a non-identity Sketch bitmap `clippingMask` (`[cx, cy, cw, ch]`)
/// into the kernel `Paint.transform` (image UV -> normalized node UV) so the
/// renderer samples exactly `[cx, cx + cw] × [cy, cy + ch]`.
pub(super) fn sketch_bitmap_crop_transform(layer: &Value) -> Option<Transform> {
    let [cx, cy, cw, ch] = sketch_bitmap_clipping_mask(layer)?;
    if [cx, cy, cw, ch] == [0., 0., 1., 1.] || cw <= 0. || ch <= 0. {
        return None;
    }
    let uv_from_node = Transform([cw, 0., 0., ch, cx, cy]);
    let transform = uv_from_node.inverse().ok()?;
    (transform.0.iter().all(|v| v.is_finite() && v.abs() <= 1e7) && transform.inverse().is_ok())
        .then_some(transform)
}

/// Inverse of `sketch_bitmap_crop_transform`: recover an axis-aligned Sketch
/// bitmap `clippingMask` (`[cx, cy, cw, ch]`) from a `Paint.transform`.
pub(super) fn sketch_bitmap_clipping_mask_from_transform(transform: Transform) -> Option<[f64; 4]> {
    let uv = transform.inverse().ok()?.0;
    if !uv.iter().all(|v| v.is_finite()) {
        return None;
    }
    let [cw, b, c, ch, cx, cy] = uv;
    if b.abs() > 1e-9 || c.abs() > 1e-9 || cw <= 0. || ch <= 0. {
        return None;
    }
    Some([cx, cy, cw, ch])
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
pub(super) fn sketch_plain_group(layer: &Value) -> bool {
    layer["_class"] == "group"
        && !matches!(layer["groupBehavior"].as_i64(), Some(1 | 2))
        && layer["clippingBehavior"].as_i64() != Some(1)
}

pub(crate) fn legacy_sketch_group_blur(layer: &Value, style: &Value) -> bool {
    sketch_plain_group(layer)
        && style.get("blurs").and_then(Value::as_array).is_none()
        && style.get("blur").is_some_and(|blur| {
            sketch_blur_enabled(blur) && blur.get("type").and_then(Value::as_i64) != Some(4)
        })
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

/// Private per-trigger fields that have no native Sketch flow representation.
/// Retain an explicit empty backdrop because it overrides destination defaults.
pub(super) fn flow_overlay_private_fields(value: &Value) -> Map<String, Value> {
    let mut out = Map::new();
    if let Some(interaction @ 0..=2) = value["interaction"].as_u64() {
        out.insert("interaction".into(), json!(interaction));
    }
    if let Some(backdrop) = value["backdrop"].as_object() {
        // Only the authored, bounded fill/blur objects are meaningful here.
        let mut fields = Map::new();
        for key in ["fill", "blur"] {
            if let Some(part) = backdrop.get(key).filter(|part| part.is_object()) {
                if part.to_string().len() <= 16_384 {
                    fields.insert(key.into(), part.clone());
                }
            }
        }
        if backdrop.is_empty() || !fields.is_empty() {
            out.insert("backdrop".into(), Value::Object(fields));
        }
    }
    out
}

pub(super) fn flow_overlay_binding_json(
    user_ns: &Value,
    settings: Option<&Value>,
    close: bool,
    toggle: bool,
) -> Option<String> {
    let private = user_ns
        .get(crate::sketch_keys::FLOW_OVERLAY_OVERRIDES)
        .map(flow_overlay_private_fields)
        .unwrap_or_default();
    if settings.is_none() && !close && !toggle && private.is_empty() {
        return None;
    }
    let mut options = private;
    options.insert("settings".into(), json!(settings));
    options.insert("closeExisting".into(), json!(close));
    options.insert("toggle".into(), json!(toggle));
    Some(Value::Object(options).to_string())
}

pub(super) fn sketch_overlay_placement(settings: &Value) -> bool {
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

pub(super) fn sketch_progressive_enabled(blur: &Value) -> bool {
    // Modern archives and legacy Plugin API aliases both occur in saved files.
    sketch_bool(blur.get("progressive")) == Some(true)
        || sketch_bool(blur.get("isProgressive")) == Some(true)
            && matches!(blur.get("type").and_then(Value::as_i64), Some(0 | 3))
}

pub(crate) fn sketch_progressive_blur(
    blur: &Value,
    size: Option<[f64; 2]>,
) -> std::result::Result<SketchProgressiveBlur, &'static str> {
    use crate::scene::{BlurRampShape, BlurStop, GradientBlurParameters, SketchBlurRamp};
    if !sketch_progressive_enabled(blur) {
        return Ok(SketchProgressiveBlur::NotProgressive);
    }
    let kind = blur.get("type").and_then(Value::as_i64).unwrap_or(0);
    if !matches!(kind, 0 | 3) {
        return Err("progressive-blur-unsupported-effect");
    }
    let default_gradient;
    let gradient = match blur.get("gradient").filter(|g| g.is_object()) {
        Some(g) => g,
        None => {
            // Sketch 2026 can enable `isProgressive: true` using its default
            // top-to-bottom linear ramp without serializing an explicit
            // `gradient` dictionary (#4659).
            default_gradient = json!({
                "_class": "gradient",
                "gradientType": 0,
                "from": "{0.5, 0}",
                "to": "{0.5, 1}",
                "stops": [
                    {"_class": "gradientStop", "position": 0.0, "color": {"alpha": 0.0}},
                    {"_class": "gradientStop", "position": 1.0, "color": {"alpha": 1.0}}
                ]
            });
            &default_gradient
        }
    };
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
    if !(2..=crate::capacity::gradient_stops_limit()).contains(&stops.len()) {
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

pub(super) fn sketch_progressive_note(
    blur: &Value,
    size: Option<[f64; 2]>,
) -> Option<&'static str> {
    sketch_progressive_blur(blur, size).err()
}

pub(super) fn sketch_zoom_parameters(blur: &Value) -> Option<crate::zoom_blur::ZoomBlur> {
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
pub(super) fn modern_blur(mut blur: Value) -> Value {
    if let Some(object) = blur.as_object_mut() {
        object.entry("layeringType").or_insert(json!(0));
    }
    blur
}

fn sketch_glass_tint_color(value: &Value, space: ColorSpace) -> Option<String> {
    match value {
        Value::Object(_) => {
            let resolved = adaptable_resolved(value);
            if !["red", "green", "blue"].iter().all(|k| {
                resolved
                    .get(*k)
                    .and_then(Value::as_f64)
                    .is_some_and(|v| v.is_finite() && (0. ..=1.).contains(&v))
            }) {
                return None;
            }
            if let Some(alpha) = resolved.get("alpha")
                && !alpha
                    .as_f64()
                    .is_some_and(|v| v.is_finite() && (0. ..=1.).contains(&v))
            {
                return None;
            }
            let color = if space == ColorSpace::DisplayP3 {
                sketch_css_color(value, space, color_alpha(value))
            } else {
                gradient_stop_color(value, space)
            };
            Some(color)
        }
        Value::String(s) => crate::color::parse(s, space).ok().map(|_| s.to_owned()),
        _ => None,
    }
}

// Native Custom Glass stores a unit depth, whereas our optical model uses
// document pixels. Anchor the portable preview at the two defaults (.5 and
// 8). The original native dictionary and the authored FD receipt are kept
// independently, including values outside this preview projection.
pub(super) const SKETCH_GLASS_DEPTH_SCALE: f64 = 16.;
pub(crate) fn sketch_glass(blur: &Value, space: ColorSpace) -> Option<Effect> {
    let explicit_material = match blur.get("glassMaterial").or_else(|| blur.get("material")) {
        None | Some(Value::Null) => None,
        Some(Value::String(value)) => match value.as_str() {
            "clear" => Some("clear"),
            "tinted" => Some("tinted"),
            "custom" => Some("custom"),
            _ => return None,
        },
        Some(_) => return None,
    };
    let is_tinted_flag = match blur.get("isTintedGlass") {
        None | Some(Value::Null) => None,
        Some(v) => Some(sketch_bool(Some(v))?),
    };
    let is_custom_flag = match blur.get("isCustomGlass") {
        None | Some(Value::Null) => None,
        Some(v) => Some(sketch_bool(Some(v))?),
    };
    let parsed_tint = match blur.get("tintColor") {
        None | Some(Value::Null) => None,
        Some(v) => Some(sketch_glass_tint_color(v, space)?),
    };
    let material = match explicit_material {
        Some(kind) => kind,
        None if is_tinted_flag == Some(true) => "tinted",
        None if is_custom_flag == Some(false) => {
            if parsed_tint.is_some() {
                "tinted"
            } else {
                "clear"
            }
        }
        None => "custom",
    };
    let number = |key: &str, default: f64, max: f64| {
        let v = match blur.get(key) {
            Some(v) => v.as_f64()?,
            None => default,
        };
        (v.is_finite() && (0. ..=max).contains(&v)).then_some(v)
    };
    let light_angle = match blur.get("lightAngle") {
        None | Some(Value::Null) => 45.,
        Some(v) => {
            let angle = v.as_f64()?;
            (angle.is_finite() && (-1e7..=1e7).contains(&angle)).then_some(angle)?
        }
    };
    let light = match blur.get("skipLightingEffects") {
        Some(v) => !sketch_bool(Some(v))?,
        None => true,
    };
    let light_intensity = if light {
        number("lightIntensity", 0.5, 1.)?
    } else {
        0.
    };
    // Legacy Sketch 2025 non-custom glass (`isCustomGlass: false` with no
    // explicit `glassMaterial` or tint) keeps balanced optical defaults even if
    // stale custom sliders remain in the native dictionary.
    let read_optics = material != "clear" || explicit_material.is_some();
    let controls = if read_optics {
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
    let (depth, refraction, dispersion) = if read_optics {
        (
            number("depth", 0.5, 1.)? * SKETCH_GLASS_DEPTH_SCALE,
            number("distortion", 0.5, 1.)?,
            number("chromaticAberrationMultiplier", 0., 1.)?,
        )
    } else {
        // Sketch 2025 default Liquid Glass (non-custom) uses balanced optical defaults.
        (0.5 * SKETCH_GLASS_DEPTH_SCALE, 0.5, 0.0)
    };
    let tint_color = if material == "clear" {
        None
    } else {
        parsed_tint
    };
    let color = tint_color.clone().unwrap_or_else(|| "#000000".into());
    Some(Effect {
        id: String::new(),
        kind: "glass".into(),
        visible: sketch_blur_enabled(blur),
        radius: number("radius", 0., 1000.)?,
        x: 0.,
        y: 0.,
        spread: 0.,
        color,
        opacity: 1.,
        blend: "normal".into(),
        amount: 0.,
        glass: Some(crate::scene::GlassParameters {
            depth,
            refraction,
            dispersion,
            bevel_size: None,
            splay: None,
            material: Some(material.into()),
            tint_color,
            light_angle,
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
        sketch_shadow_offset: false,
        sketch_backdrop: true,
        shader: None,
    })
}

pub(super) fn sketch_blur_value(e: &Effect, settings: ColorSettings) -> Value {
    let [x, y] = e
        .zoom_blur
        .map(|zoom| zoom.center)
        .or(e.motion_zoom_origin)
        .unwrap_or([0.5, 0.5]);
    let exported_radius = if let Some(z) = e.zoom_blur {
        z.amount
    } else if e.kind == "blur"
        || matches!(e.kind.as_str(), "background-blur" | "glass") && !e.sketch_backdrop
    {
        // Generic Figma/CSS `blur` and non-Sketch `background-blur`/`glass`
        // define `radius = 2 * sigma`, whereas Sketch's blur radius equals
        // `sigma` (#4659).
        e.radius.max(0.) * 0.5
    } else {
        e.radius.max(0.)
    };
    let mut value = json!({"_class":"blur","isEnabled":e.visible,
        "center": format!("{{{x}, {y}}}"),
        "motionAngle":if e.motion_angle == 0. { 0. } else { -e.motion_angle },
        "radius":exported_radius,
        "saturation":e.color_controls.map_or(1.,|c|c.saturation),
        "type":match e.kind.as_str() {"background-blur"=>3,"motion-blur"=>1,"zoom-blur"=>2,_=>0}});
    if let Some(g) = &e.glass {
        let material = g.material.as_deref().unwrap_or(if g.tint_color.is_some() {
            "tinted"
        } else {
            "custom"
        });
        value["type"] = json!(4);
        value["glassMaterial"] = json!(material);
        value["isCustomGlass"] = json!(material == "custom");
        if material == "tinted" {
            value["isTintedGlass"] = json!(true);
        }
        if material != "clear"
            && let Some(tint) = &g.tint_color
            && let Ok(rgba) = hex_to_rgba(tint, 1., settings)
        {
            value["tintColor"] = rgba;
        }
        value["brightness"] =
            json!((1. + e.color_controls.map_or(0., |c| c.brightness)).clamp(0., 2.));
        value["saturation"] = json!(e.color_controls.map_or(1., |c| c.saturation).clamp(0., 2.));
        value["depth"] = json!((g.depth / SKETCH_GLASS_DEPTH_SCALE).clamp(0., 1.));
        value["distortion"] = json!(g.refraction.clamp(0., 1.));
        value["chromaticAberrationMultiplier"] = json!(g.dispersion.clamp(0., 1.));
        value["lightAngle"] = json!(if g.light_angle.is_finite() {
            g.light_angle
        } else {
            45.
        });
        value["lightIntensity"] = json!(g.light_intensity.clamp(0., 1.));
        value["skipLightingEffects"] = json!(g.light_intensity == 0.);
        if e.gradient_blur.is_some() {
            value["isProgressive"] = json!(true);
        }
    } else if e.kind == "glass" {
        // A legacy frost-glass effect samples the backdrop, not its own layer.
        // Keep it a backdrop glass with neutral optics instead of emitting a
        // foreground Gaussian blur (type 0).
        value["type"] = json!(4);
        value["glassMaterial"] = json!("clear");
        value["isCustomGlass"] = json!(false);
        value["depth"] = json!(0.);
        value["distortion"] = json!(0.);
        value["chromaticAberrationMultiplier"] = json!(0.);
        value["lightIntensity"] = json!(0.);
        value["skipLightingEffects"] = json!(true);
    }
    value
}

pub(super) fn modern_blurs(first: &Value, additional: Vec<Value>) -> Value {
    Value::Array(
        std::iter::once(modern_blur(first.clone()))
            .chain(additional)
            .collect(),
    )
}

// Patch only the modeled native controls that actually changed. In
// particular, editing frost must not quantize a small original unit depth or
// discard disabled effects, progressive flags, and future optional native fields.
pub(super) fn edited_glass_blurs(
    source: &Value,
    current: &[Effect],
    settings: ColorSettings,
) -> Option<(Vec<Value>, bool)> {
    let old: Vec<Effect> = serde_json::from_value(source.get("effects")?.clone()).ok()?;
    let current = blur_projection(current);
    if old.len() != current.len() {
        return None;
    }
    let (mut parts, had_array) = if let Some(array) = source.get("blurs").and_then(Value::as_array)
    {
        (array.clone(), true)
    } else if let Some(single) = source.get("blur").filter(|v| v.is_object()) {
        (vec![single.clone()], false)
    } else {
        return None;
    };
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
        let baseline = sketch_blur_value(before, settings);
        let update = sketch_blur_value(after, settings);
        let baseline_map = baseline.as_object()?;
        let update_map = update.as_object()?;
        let raw_map = raw.as_object_mut()?;
        for (key, value) in update_map {
            if baseline_map.get(key) != Some(value) {
                raw_map.insert(key.clone(), value.clone());
            }
        }
        for key in baseline_map.keys() {
            if !update_map.contains_key(key) {
                raw_map.remove(key);
            }
        }
    }
    if matched.next().is_some() {
        return None;
    }
    Some((parts, had_array))
}
// Old FD files may contain admitted paints in the former noise-retention
// list. Do not resurrect or duplicate those paints on compatibility export.
pub(super) fn inactive_retained_noise(node: &Node, part: &Value, borders: bool) -> bool {
    if part.get("image").is_some() {
        return false;
    }
    match part.get("fillType").and_then(Value::as_u64).unwrap_or(0) {
        0 => part.get("color").is_some(),
        1..=3 => node
            .bindings
            .get(if borders {
                crate::sketch_keys::SOURCE_STROKE_GRADIENTS
            } else {
                crate::sketch_keys::SOURCE_GRADIENTS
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
pub(super) fn copy_inactive_noise(source: &Value, target: Option<&mut Value>) {
    if let Some(target) = target.and_then(Value::as_object_mut) {
        for key in ["noiseIndex", "noiseIntensity", "noiseFillType"] {
            if let Some(value) = source.get(key) {
                target.insert(key.into(), value.clone());
            }
        }
    }
}
pub(super) fn native_effect_projection(style: &Value) -> Value {
    json!({"blurs":sketch_blurs(style).into_iter().cloned().map(modern_blur).collect::<Vec<_>>(),"shadows":style.get("shadows"),"innerShadows":style.get("innerShadows"),"colorControls":style.get("colorControls")})
}

pub(super) fn restored_effect_model(owner: &Value, style: &Value) -> Option<Vec<Effect>> {
    let receipt = owner.pointer("/userInfo/com.futureox.design-kernel/legacyEffectModel")?;
    if receipt.get("native") != Some(&native_effect_projection(style)) {
        return None;
    }
    let effects: Vec<Effect> = serde_json::from_value(receipt.get("effects")?.clone()).ok()?;
    (effects.len() <= 16 && effects.iter().all(|e| e.validate_material().is_ok()))
        .then_some(effects)
}

pub(super) fn native_stroke_projection(style: &Value) -> Value {
    json!({
        "borders": style.get("borders"),
        "borderOptions": style.get("borderOptions"),
        "miterLimit": style.get("miterLimit"),
        "startMarkerType": style.get("startMarkerType"),
        "endMarkerType": style.get("endMarkerType"),
    })
}

pub(super) fn stroke_needs_model_receipt(strokes: &[Stroke]) -> bool {
    let Some(first) = strokes.first() else {
        return false;
    };
    strokes.iter().any(|s| {
        s.dash_offset != 0.
            || s.cap != first.cap
            || s.join != first.join
            || s.dash != first.dash
            || s.start_marker != first.start_marker
            || s.end_marker != first.end_marker
            || s.center_dashes != first.center_dashes
            || (s.miter_limit - first.miter_limit).abs() > 1e-9
    })
}

pub(super) fn stroke_model_receipt(style: &Value, strokes: &[Stroke]) -> Value {
    let entries: Vec<Value> = strokes
        .iter()
        .map(|s| {
            json!({
                "cap": s.cap,
                "join": s.join,
                "miterLimit": s.miter_limit,
                "dash": s.dash,
                "dashOffset": s.dash_offset,
                "centerDashes": s.center_dashes,
                "startMarker": s.start_marker,
                "endMarker": s.end_marker,
            })
        })
        .collect();
    json!({
        "native": native_stroke_projection(style),
        "strokes": entries,
    })
}

pub(super) fn restore_stroke_model(owner: &Value, style: &Value, strokes: &mut [Stroke]) -> bool {
    let Some(receipt) = owner.pointer("/userInfo/com.futureox.design-kernel/strokeModel") else {
        return false;
    };
    if receipt.get("native") != Some(&native_stroke_projection(style)) {
        return false;
    }
    let Some(entries) = receipt.get("strokes").and_then(Value::as_array) else {
        return false;
    };
    if entries.len() != strokes.len() {
        return false;
    }
    let mut candidate = strokes.to_vec();
    for (stroke, entry) in candidate.iter_mut().zip(entries) {
        let Some(cap) = entry.get("cap").and_then(Value::as_str) else {
            return false;
        };
        let Some(join) = entry.get("join").and_then(Value::as_str) else {
            return false;
        };
        let Some(miter_limit) = entry
            .get("miterLimit")
            .and_then(Value::as_f64)
            .filter(|v| v.is_finite() && (1. ..=crate::stroke::MITER_LIMIT_MAX).contains(v))
        else {
            return false;
        };
        let Some(dash) = entry.get("dash").and_then(Value::as_str) else {
            return false;
        };
        let Some(dash_offset) = entry
            .get("dashOffset")
            .and_then(Value::as_f64)
            .filter(|v| v.is_finite() && v.abs() <= 1e7)
        else {
            return false;
        };
        let Some(center_dashes) = sketch_bool(entry.get("centerDashes")) else {
            return false;
        };
        let Ok(start_marker) =
            serde_json::from_value::<crate::stroke::Marker>(entry["startMarker"].clone())
        else {
            return false;
        };
        let Ok(end_marker) =
            serde_json::from_value::<crate::stroke::Marker>(entry["endMarker"].clone())
        else {
            return false;
        };
        stroke.cap = cap.to_owned();
        stroke.join = join.to_owned();
        stroke.miter_limit = miter_limit;
        stroke.dash = dash.to_owned();
        stroke.dash_offset = dash_offset;
        stroke.center_dashes = center_dashes;
        stroke.start_marker = start_marker;
        stroke.end_marker = end_marker;
        if crate::stroke::validate(stroke).is_err() {
            return false;
        }
    }
    strokes.clone_from_slice(&candidate);
    true
}

/// Authored kernel node fields with no native Sketch carrier ride our
/// namespaced layer userInfo. The report surfaces them so external Sketch
/// readers know the native layer omits them, while our own import restores
/// the exact editable field.
pub(super) fn export_sketch_node_userinfo_fields(
    node: &Node,
    user_info: &mut Map<String, Value>,
    lossy: &mut Vec<String>,
) {
    if node.path_offset != 0. {
        user_info.insert("pathOffset".into(), json!(node.path_offset));
        if !lossy.iter().any(|note| note == "pathOffset-in-userInfo") {
            lossy.push("pathOffset-in-userInfo".into());
        }
    }
    if let Some(sticky_scroll) = node.sticky_scroll {
        user_info.insert("stickyScroll".into(), json!(sticky_scroll));
        if !lossy.iter().any(|note| note == "stickyScroll-in-userInfo") {
            lossy.push("stickyScroll-in-userInfo".into());
        }
    }
}

// Sketch's native angular gradient stores two points, not a full UV basis.
// A proof is restricted to the exact slot, frame size and gradient exported.
// Preserve external edits by ignoring stale (or malformed) receipts.
fn native_angular(style: &Value, index: usize) -> Option<Value> {
    let border = style.get("borders")?.get(index)?;
    let gradient = border.get("gradient")?;
    if gradient.get("gradientType")?.as_u64()? != 2 {
        return None;
    }
    let from = gradient.get("from")?.as_str()?;
    let to = gradient.get("to")?.as_str()?;
    // Stops remain entirely native. Do not copy a potentially large ramp.
    (from.len() <= 160 && to.len() <= 160).then(|| json!([from, to, gradient.get("elipseLength")]))
}

fn normal_carrier(style: &Value, node: &Node) -> bool {
    matches!(node.kind.as_str(), "frame" | "group" | "section")
        && style
            .pointer("/contextSettings/blendMode")
            .and_then(Value::as_u64)
            == Some(0)
}

pub(super) fn save_appearance_receipts(node: &Node, style: &Value, info: &mut Map<String, Value>) {
    if node.mask
        && node.opacity == 1.0
        && let Some(slider) = style
            .pointer("/contextSettings/opacity")
            .and_then(Value::as_f64)
        && (0.0..1.0).contains(&slider)
        && crate::sketch_fade::active(node)
    {
        info.insert("inactiveFadeSlider".into(), json!(slider));
    }
    if node.blend == "pass-through" && normal_carrier(style, node) {
        info.insert("passThrough".into(), Value::Bool(true));
    }
    let mut angular = Map::new();
    for (i, stroke) in node.strokes.iter().enumerate() {
        if stroke.paint.kind == "angular"
            && let Some(matrix) = stroke.paint.transform
            && let Some(native) = native_angular(style, i)
        {
            angular.insert(
                i.to_string(),
                json!({
                    "native": native, "size": [node.width, node.height],
                    "matrix": matrix, "angle": stroke.paint.angle
                }),
            );
        }
    }
    if !angular.is_empty() {
        info.insert("angularBorders".into(), Value::Object(angular));
    }
}

fn restore_appearance_receipts(node: &mut Node, style: &Value, info: &Value) {
    if node.blend == "normal"
        && normal_carrier(style, node)
        && sketch_bool(info.get("passThrough")) == Some(true)
    {
        node.blend = "pass-through".into();
    }
    let Some(saved) = info.get("angularBorders").and_then(Value::as_object) else {
        return;
    };
    for (i, stroke) in node.strokes.iter_mut().enumerate() {
        if stroke.paint.kind != "angular" {
            continue;
        }
        let Some(entry) = saved.get(&i.to_string()) else {
            continue;
        };
        if let Some(native) = native_angular(style, i)
            && entry.get("native") == Some(&native)
            && entry.pointer("/size/0").and_then(Value::as_f64) == Some(node.width)
            && entry.pointer("/size/1").and_then(Value::as_f64) == Some(node.height)
            && let Some(matrix) = entry
                .get("matrix")
                .and_then(|m| <crate::math::Transform as serde::Deserialize>::deserialize(m).ok())
            && matrix.0.iter().all(|v| v.is_finite() && v.abs() <= 1e7)
            && matrix.inverse().is_ok()
            && let Some(angle) = entry
                .get("angle")
                .and_then(Value::as_f64)
                .filter(|a| a.is_finite())
        {
            stroke.paint.transform = Some(matrix);
            stroke.paint.angle = angle;
        }
    }
}

pub(super) fn restore_sketch_node_userinfo_fields(node: &mut Node, user_ns: &Value, layer: &Value) {
    if let Some(style) = layer.get("style") {
        restore_appearance_receipts(node, style, user_ns);
    }
    if let Some(offset) = user_ns
        .get("pathOffset")
        .and_then(Value::as_f64)
        .filter(|value| value.is_finite() && value.abs() <= 10000.)
        && offset != 0.
        && !matches!(
            node.kind.as_str(),
            "text" | "group" | "frame" | "section" | "slice"
        )
    {
        node.path_offset = offset;
    }
    if let Some(sticky_scroll) = sketch_bool(user_ns.get("stickyScroll"))
        && node.fixed_to_viewport != Some(true)
    {
        node.sticky_scroll = Some(sticky_scroll);
    }
}

pub(super) fn is_sketch_blur(effect: &Effect) -> bool {
    matches!(
        effect.kind.as_str(),
        "blur" | "gaussian-blur" | "motion-blur" | "zoom-blur" | "background-blur" | "glass"
    )
}

pub(super) fn blur_projection(effects: &[Effect]) -> Vec<Effect> {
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scene::{Document, GlassParameters};
    use std::io::Write;

    fn glass_doc(glass: GlassParameters, radius: f64) -> Document {
        let mut node = crate::facet::sample_node("glass-1", "rectangle");
        node.name = "Liquid Glass".into();
        node.width = 200.;
        node.height = 120.;
        let effect_color = glass.tint_color.clone().unwrap_or_else(|| "#000000".into());
        node.effects.push(Effect {
            id: "fx-glass".into(),
            kind: "glass".into(),
            visible: true,
            radius,
            x: 0.,
            y: 0.,
            spread: 0.,
            color: effect_color,
            opacity: 1.,
            blend: "normal".into(),
            amount: 0.,
            glass: Some(glass),
            color_controls: None,
            texture: None,
            noise: None,
            gradient_blur: None,
            inactive_gradient_blur: None,
            zoom_blur: None,
            motion_angle: 0.,
            motion_zoom_origin: None,
            show_shadow_behind_node: None,
            shadow_knockout: false,
            sketch_shadow_offset: false,
            sketch_backdrop: true,
            shader: None,
        });
        let mut doc: Document = serde_json::from_value(json!({
            "schemaVersion": 17,
            "id": "glass-doc",
            "name": "Glass",
            "pages": [{"id": "page-1", "name": "Page 1", "children": ["glass-1"], "background": "#ffffff"}],
            "nodes": {}
        }))
        .unwrap();
        doc.nodes.insert("glass-1".into(), node);
        doc
    }

    fn strip_futureox_userinfo(archive: &[u8]) -> Vec<u8> {
        let mut files = read_zip(archive).unwrap();
        let page_key = files
            .keys()
            .find(|k| k.starts_with("pages/"))
            .unwrap()
            .clone();
        let mut page: Value = serde_json::from_slice(&files[&page_key]).unwrap();
        for layer in page["layers"].as_array_mut().unwrap() {
            if let Some(obj) = layer.as_object_mut() {
                obj.remove("userInfo");
            }
        }
        files.insert(page_key, serde_json::to_vec(&page).unwrap());
        let mut sink = std::io::Cursor::new(Vec::new());
        {
            let mut zip = zip::ZipWriter::new(&mut sink);
            let options = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Deflated);
            for (name, bytes) in files {
                zip.start_file(name, options).unwrap();
                zip.write_all(&bytes).unwrap();
            }
            zip.finish().unwrap();
        }
        sink.into_inner()
    }

    fn native_blur_zip(blur: Value, modern: bool) -> Vec<u8> {
        let mut style = json!({
            "_class": "style",
            "fills": [],
            "borders": [],
            "shadows": [],
            "contextSettings": {"_class": "graphicsContextSettings", "blendMode": 0, "opacity": 1.0}
        });
        if modern {
            style["blurs"] = json!([blur]);
        } else {
            style["blur"] = blur;
        }
        let layer = json!({
            "_class": "rectangle",
            "do_objectID": "GLASS-1",
            "name": "Glass Layer",
            "frame": {"_class": "rect", "x": 0.0, "y": 0.0, "width": 160.0, "height": 96.0},
            "style": style
        });
        let mut sink = std::io::Cursor::new(Vec::new());
        {
            let mut zip = zip::ZipWriter::new(&mut sink);
            let options = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Deflated);
            for (name, val) in [
                ("meta.json", json!({"appVersion": "2026.4"})),
                (
                    "document.json",
                    json!({"_class": "document", "do_objectID": "DOC-1", "colorSpace": 1,
                           "pages": [{"_ref": "pages/p1"}]}),
                ),
                (
                    "pages/p1.json",
                    json!({"_class": "page", "do_objectID": "p1", "name": "Page 1", "layers": [layer]}),
                ),
            ] {
                zip.start_file(name, options).unwrap();
                zip.write_all(&serde_json::to_vec(&val).unwrap()).unwrap();
            }
            zip.finish().unwrap();
        }
        sink.into_inner()
    }

    #[test]
    fn sketch_glass_clear_tinted_custom_roundtrip_losslessly_through_native_blur() {
        let cases = [
            (
                "clear",
                GlassParameters {
                    bevel_size: None,
                    splay: None,
                    material: Some("clear".into()),
                    tint_color: None,
                    depth: 8.,
                    refraction: 0.5,
                    dispersion: 0.,
                    light_angle: 120.,
                    light_intensity: 0.75,
                },
                6.,
            ),
            (
                "tinted",
                GlassParameters {
                    bevel_size: None,
                    splay: None,
                    material: Some("tinted".into()),
                    tint_color: Some("#3388ff".into()),
                    depth: 10.,
                    refraction: 0.65,
                    dispersion: 0.15,
                    light_angle: -30.,
                    light_intensity: 0.6,
                },
                12.,
            ),
            (
                "custom",
                GlassParameters {
                    bevel_size: None,
                    splay: None,
                    material: Some("custom".into()),
                    tint_color: Some("color(srgb 0.2 0.6 1 / 0.5)".into()),
                    depth: 12.,
                    refraction: 0.8,
                    dispersion: 0.35,
                    light_angle: 210.,
                    light_intensity: 0.9,
                },
                14.,
            ),
        ];

        for (label, expected, radius) in cases {
            let doc = glass_doc(expected.clone(), radius);
            let exported = export_sketch(&doc).unwrap();
            // Strip Futureox private userInfo so re-import MUST reconstruct every
            // field strictly from the native Sketch blur dictionary.
            let native_only = strip_futureox_userinfo(&exported);
            let reopened = import_sketch(&native_only).unwrap();
            let node = reopened
                .nodes
                .values()
                .find(|n| n.name == "Liquid Glass")
                .expect(label);
            let fx = node.effects.first().expect(label);
            assert_eq!(fx.kind, "glass", "{label}");
            assert!((fx.radius - radius).abs() < 1e-9, "{label}");
            let got = fx.glass.as_ref().expect(label);
            assert_eq!(got.material, expected.material, "{label}");
            assert_eq!(got.tint_color, expected.tint_color, "{label}");
            assert!(
                (got.light_angle - expected.light_angle).abs() < 1e-9,
                "{label}"
            );
            assert!(
                (got.light_intensity - expected.light_intensity).abs() < 1e-9,
                "{label}"
            );
            assert!((got.depth - expected.depth).abs() < 1e-9, "{label}");
            assert!(
                (got.refraction - expected.refraction).abs() < 1e-9,
                "{label}"
            );
            assert!(
                (got.dispersion - expected.dispersion).abs() < 1e-9,
                "{label}"
            );
        }
    }

    #[test]
    fn sketch_glass_preserves_is_progressive_and_clears_tint_when_switched_to_clear() {
        let native_blur = json!({
            "_class": "blur",
            "isEnabled": true,
            "type": 4,
            "radius": 10.0,
            "isCustomGlass": false,
            "glassMaterial": "tinted",
            "isTintedGlass": true,
            "tintColor": {"_class": "color", "red": 0.2, "green": 0.4, "blue": 0.8, "alpha": 1.0},
            "lightAngle": 135.0,
            "lightIntensity": 0.8,
            "skipLightingEffects": false,
            "isProgressive": true,
            "gradient": {
                "_class": "gradient",
                "gradientType": 0,
                "from": "{0, 0.5}",
                "to": "{1, 0.5}",
                "stops": [
                    {"_class": "gradientStop", "position": 0.0, "color": {"alpha": 0.0}},
                    {"_class": "gradientStop", "position": 1.0, "color": {"alpha": 1.0}}
                ]
            }
        });
        for modern in [false, true] {
            let mut doc = import_sketch(&native_blur_zip(native_blur.clone(), modern)).unwrap();
            let glass = doc.nodes["GLASS-1"].effects[0].glass.as_ref().unwrap();
            assert_eq!(glass.material.as_deref(), Some("tinted"));
            assert_eq!(glass.tint_color.as_deref(), Some("#3366cc"));
            assert!((glass.light_angle - 135.0).abs() < 1e-9);
            assert!((glass.light_intensity - 0.8).abs() < 1e-9);

            // Edit lightAngle and switch tinted -> clear; isProgressive & gradient must survive,
            // while stale tintColor / isTintedGlass must be removed cleanly.
            let g_mut = doc.nodes.get_mut("GLASS-1").unwrap().effects[0]
                .glass
                .as_mut()
                .unwrap();
            g_mut.light_angle = 75.0;
            g_mut.material = Some("clear".into());
            g_mut.tint_color = None;

            let exported = export_sketch(&doc).unwrap();
            let files = read_zip(&exported).unwrap();
            let page_key = files.keys().find(|k| k.starts_with("pages/")).unwrap();
            let page: Value = serde_json::from_slice(&files[page_key]).unwrap();
            let style = &page["layers"][0]["style"];
            let blur_out = if modern {
                &style["blurs"][0]
            } else {
                &style["blur"]
            };
            assert_eq!(blur_out["isProgressive"], json!(true), "modern={modern}");
            assert!(blur_out.get("gradient").is_some(), "modern={modern}");
            assert_eq!(blur_out["lightAngle"], json!(75.0), "modern={modern}");
            assert_eq!(blur_out["glassMaterial"], json!("clear"), "modern={modern}");
            assert!(blur_out.get("tintColor").is_none(), "modern={modern}");
            assert!(blur_out.get("isTintedGlass").is_none(), "modern={modern}");
        }
    }

    #[test]
    fn non_sketch_glass_exports_as_halved_backdrop_glass() {
        let mut modern = glass_doc(
            GlassParameters {
                bevel_size: None,
                splay: None,
                material: Some("clear".into()),
                tint_color: None,
                depth: 8.,
                refraction: 0.5,
                dispersion: 0.,
                light_angle: 45.,
                light_intensity: 0.5,
            },
            8.,
        );
        modern.nodes.get_mut("glass-1").unwrap().effects[0].sketch_backdrop = false;
        let exported = export_sketch(&modern).unwrap();
        let files = read_zip(&exported).unwrap();
        let page_key = files.keys().find(|key| key.starts_with("pages/")).unwrap();
        let page: Value = serde_json::from_slice(&files[page_key]).unwrap();
        let blur = &page["layers"][0]["style"]["blur"];
        assert_eq!(blur["type"], json!(4));
        assert_eq!(blur["radius"], json!(4.));

        let mut legacy = glass_doc(
            GlassParameters {
                bevel_size: None,
                splay: None,
                material: Some("clear".into()),
                tint_color: None,
                depth: 0.,
                refraction: 0.,
                dispersion: 0.,
                light_angle: 45.,
                light_intensity: 0.,
            },
            4.,
        );
        let effect = &mut legacy.nodes.get_mut("glass-1").unwrap().effects[0];
        effect.glass = None;
        effect.sketch_backdrop = false;
        effect.amount = 0.;
        effect.opacity = 0.;
        let exported = export_sketch(&legacy).unwrap();
        let files = read_zip(&exported).unwrap();
        let page_key = files.keys().find(|key| key.starts_with("pages/")).unwrap();
        let page: Value = serde_json::from_slice(&files[page_key]).unwrap();
        let blur = &page["layers"][0]["style"]["blur"];
        assert_eq!(blur["type"], json!(4));
        assert_eq!(blur["radius"], json!(2.));
        assert_eq!(blur["glassMaterial"], json!("clear"));
        assert_eq!(blur["distortion"], json!(0.));
        assert_eq!(blur["skipLightingEffects"], json!(true));
    }

    #[test]
    fn sketch_glass_rejects_malformed_material_tint_and_light_angle_fail_closed() {
        let bad_material =
            json!({"_class": "blur", "isEnabled": true, "type": 4, "glassMaterial": "frosted"});
        assert!(sketch_glass(&bad_material, ColorSpace::Srgb).is_none());

        let bad_tint =
            json!({"_class": "blur", "isEnabled": true, "type": 4, "tintColor": "not-a-color"});
        assert!(sketch_glass(&bad_tint, ColorSpace::Srgb).is_none());

        let bad_angle =
            json!({"_class": "blur", "isEnabled": true, "type": 4, "lightAngle": "diagonal"});
        assert!(sketch_glass(&bad_angle, ColorSpace::Srgb).is_none());

        // Native Sketch 2026 tinted glass detected from isCustomGlass:false + valid tintColor
        let implicit_tinted = json!({
            "_class": "blur", "isEnabled": true, "type": 4,
            "isCustomGlass": false,
            "tintColor": {"_class": "color", "red": 1.0, "green": 0.0, "blue": 0.0, "alpha": 1.0},
            "lightAngle": -60.0
        });
        let fx = sketch_glass(&implicit_tinted, ColorSpace::Srgb).unwrap();
        let g = fx.glass.unwrap();
        assert_eq!(g.material.as_deref(), Some("tinted"));
        assert_eq!(g.tint_color.as_deref(), Some("#ff0000"));
        assert!((g.light_angle - (-60.0)).abs() < 1e-9);
    }
}

pub(super) fn native_paragraph_style(
    style: &crate::font::TextStyle,
    font_size: f64,
) -> Map<String, Value> {
    let mut para = Map::new();
    para.insert("_class".into(), json!("paragraphStyle"));
    para.insert(
        "alignment".into(),
        json!(super::sketch_export::paragraph_alignment(&style.align)),
    );
    if !style.line_height_auto {
        if !style.has_fixed_line_height() && style.line_box_baseline.is_empty() {
            para.insert("lineHeightMultiple".into(), json!(style.line_height));
        } else {
            let px = style.line_height_at(font_size);
            para.insert("minimumLineHeight".into(), json!(px));
            para.insert("maximumLineHeight".into(), json!(px));
        }
    }
    if style.paragraph_spacing != 0. {
        para.insert("paragraphSpacing".into(), json!(style.paragraph_spacing));
    }
    if style.paragraph_indent != 0. {
        para.insert("firstLineHeadIndent".into(), json!(style.paragraph_indent));
    }
    super::sketch_text_lists::apply_native_text_lists(&mut para, Some(style), None);
    para
}

/// Shared text styles carry typography, optional color, native OpenType
/// selectors, lists, and the two Sketch include flags.
pub(super) fn export_sketch_shared_text_style(
    doc: &Document,
    style_id: &str,
    shared: &crate::design_system::SharedStyle,
    system: &crate::design_system::DesignSystem,
    images: &mut super::sketch_export::ExportedImages,
) -> Result<Value> {
    use super::sketch_export::{
        hex_to_rgba, sketch_font_descriptor, sketch_id, sketch_shared_style_id,
    };
    let style: Option<crate::font::TextStyle> = serde_json::from_value(shared.value.clone()).ok();
    let font_size = shared
        .value
        .get("fontSize")
        .and_then(Value::as_f64)
        .filter(|size| (1. ..=4096.).contains(size))
        .unwrap_or(16.);
    let original_face = system
        .sketch_containers
        .get("sharedStyleFidelity")
        .and_then(|styles| styles.get(style_id))
        .and_then(|f| f.pointer("/model/value/fontId"))
        .and_then(Value::as_str)
        .filter(|name| {
            *name != "default"
                && !name.is_empty()
                && name.len() <= 128
                && !name.chars().any(char::is_control)
        });
    let mut style_lossy = Vec::new();
    let mut encoded = style.as_ref().map(|s| {
        let mut descriptor = sketch_font_descriptor(
            doc,
            &mut images.font_weight_axes,
            &s.font_id,
            font_size,
            s.weight,
            original_face,
        );
        if let Some(settings) = super::text_features::style_settings(s, &mut style_lossy) {
            descriptor["attributes"]["featureSettings"] = settings;
        }
        super::sketch_text_lists::note_style_list_lossy(s, &mut style_lossy);
        let embedded_static = doc.fonts.contains_key(&s.font_id)
            && !images
                .font_weight_axes
                .get(&s.font_id)
                .is_some_and(|axis| axis.variable);
        if !embedded_static && s.weight != 400. {
            descriptor["attributes"]["variation"]["2003265652"] =
                json!(s.weight.to_string().parse::<f64>().unwrap_or(f64::from(s.weight)));
        }
        for axis in &s.variations {
            if let Ok(bytes) = axis.tag.as_bytes().try_into() {
                descriptor["attributes"]["variation"][u32::from_be_bytes(bytes).to_string()] =
                    json!(axis.value);
            }
        }
        let mut para = native_paragraph_style(s, font_size);
        para.insert(
            "allowsDefaultTighteningForTruncation".into(),
            json!(0),
        );
        json!({
            "_class": "textStyle",
            "verticalAlignment": match s.vertical_align.as_str() { "center" => 1, "bottom" => 2, _ => 0 },
            "encodedAttributes": {
                "MSAttributedStringFontAttribute": descriptor,
                "kerning": s.letter_spacing,
                "paragraphStyle": para,
                "allowsDefaultTighteningForTruncation": 0
            }
        })
    });
    if let (Some(text), Some(color)) = (
        encoded.as_mut(),
        shared.value.get("color").and_then(Value::as_str),
    ) {
        text["encodedAttributes"]["MSAttributedStringColorAttribute"] =
            hex_to_rgba(color, 1., images.color_settings.unwrap_or_default())?;
    }
    if let Some(text) = encoded.as_mut() {
        if shared.value.get("underline").and_then(Value::as_bool) == Some(true) {
            text["encodedAttributes"]["underlineStyle"] = json!(1);
        }
        if shared.value.get("strikethrough").and_then(Value::as_bool) == Some(true) {
            text["encodedAttributes"]["strikethroughStyle"] = json!(1);
        }
        match style.as_ref().map(|s| s.text_case) {
            Some(crate::font::TextCase::Upper) => {
                text["encodedAttributes"]["MSAttributedStringTextTransformAttribute"] = json!(1);
            }
            Some(crate::font::TextCase::Lower) => {
                text["encodedAttributes"]["MSAttributedStringTextTransformAttribute"] = json!(2);
            }
            _ => {}
        }
        if shared.value.get("italic").and_then(Value::as_bool) == Some(true) {
            text["italic"] = json!(true);
        }
        for flag in ["includeColor", "includeAlignment"] {
            if shared.value.get(flag).and_then(Value::as_bool) == Some(false) {
                text[flag] = json!(false);
            }
        }
    }
    let text_style_value = encoded.unwrap_or(Value::Null);
    let mut object = json!({
        "_class": "sharedStyle",
        "do_objectID": sketch_shared_style_id(style_id),
        "name": shared.name,
        "value": {
            "_class": "style",
            "do_objectID": sketch_id(&format!("{style_id}-value")),
            "textStyle": text_style_value
        }
    });
    for flag in ["includeColor", "includeAlignment"] {
        if shared.value.get(flag).and_then(Value::as_bool) == Some(false) {
            object[flag] = json!(false);
            object["value"][flag] = json!(false);
        }
    }
    super::sketch_export_compat::attach_shared_style_lossy(&mut object, &style_lossy);
    Ok(object)
}

pub(super) fn sketch_text_attributed_override(local: &Value, shared: &Value) -> bool {
    let fields = |attrs: &Value| {
        let para = attrs.get("paragraphStyle");
        json!({
            "font": attrs.get("MSAttributedStringFontAttribute"),
            "kerning": attrs.get("kerning"),
            "underline": attrs.get("underlineStyle"),
            "strike": attrs.get("strikethroughStyle"),
            "case": attrs.get("MSAttributedStringTextTransformAttribute"),
            "vertical": attrs.get("textStyleVerticalAlignmentKey"),
            "color": attrs.get("MSAttributedStringColorAttribute"),
            "paragraph": para.map(|p| json!({
                "align": p.get("alignment"),
                "min": p.get("minimumLineHeight"),
                "max": p.get("maximumLineHeight"),
                "spacing": p.get("paragraphSpacing"),
                "indent": p.get("firstLineHeadIndent"),
                "lineSpacing": p.get("lineSpacing"),
                "multiple": p.get("lineHeightMultiple"),
                "lists": p.get("textLists"),
            })),
        })
    };
    fields(local) != fields(shared)
}
