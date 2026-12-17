//! Vector opacity ramps in PDF. The mask is a DeviceGray shading. The source
//! is one isolated transparency group, so overlapping children and strokes
//! do not accumulate the mask twice. No raster image of the layer is made.
use super::{
    ColorSettings, Document, Fonts, Node, Paint, Pdf, Point, Transform, num, visit_body,
    visit_node, visit_siblings, write_transform,
};
use std::{collections::BTreeSet, fmt::Write};

fn alpha_function(pdf: &mut Pdf, paint: &Paint) -> Result<String, String> {
    let mut stops = Vec::with_capacity(paint.stops.len() + 2);
    for stop in crate::gradient_color::sorted_stops(&paint.stops) {
        let alpha = crate::color::parse(&stop.color, crate::color::ColorSpace::Srgb)?.2;
        stops.push((stop.offset + 0.0, [alpha]));
    }
    function(pdf, stops)
}

fn function<const N: usize>(
    pdf: &mut Pdf,
    mut stops: Vec<(f64, [f64; N])>,
) -> Result<String, String> {
    stops.sort_by(|a, b| a.0.total_cmp(&b.0));
    if has_lower_endpoint_step(&stops) {
        return endpoint_piecewise_function(pdf, &stops);
    }
    segmented(stops, |lo, hi| {
        if !lo.into_iter().chain(hi).all(|v| (0. ..=1.).contains(&v)) {
            return Err("Invalid PDF gradient stops".into());
        }
        let lo = lo.map(|v| v.to_string()).join(" ");
        let hi = hi.map(|v| v.to_string()).join(" ");
        Ok(format!(
            "<< /FunctionType 2 /Domain [0 1] /C0 [{lo}] /C1 [{hi}] /N 1 >>"
        ))
    })
}

/// The lower pad boundary uses the first stop of a coincident run while the
/// open interval after it uses the last stop. PDF Type 2/3 subfunctions are
/// continuous at their domain start, so endpoint steps need a calculator
/// function branch; callers pass stops already sorted by offset.
pub(super) fn has_lower_endpoint_step<T: PartialEq>(stops: &[(f64, T)]) -> bool {
    if stops.len() < 2 {
        return false;
    }
    let first = stops[0].0;
    let mut end = 1;
    while end < stops.len() && stops[end].0 == first {
        end += 1;
    }
    end > 1 && stops[0].1 != stops[end - 1].1
}

/// Build a PDF Type 4 function matching the CPU `GradientCoordinates::locate`
/// partition: pad outside the stop span, the first stop at the lower pad
/// endpoint, the last stop at interior coincident offsets, and the first stop
/// at the upper pad endpoint when it is 1 (the CPU's Pad clamp).
pub(super) fn endpoint_piecewise_function<const N: usize>(
    pdf: &mut Pdf,
    stops: &[(f64, [f64; N])],
) -> Result<String, String> {
    if stops.is_empty() {
        return Err("Missing opacity stop".into());
    }
    if stops.iter().any(|(offset, values)| {
        !(0. ..=1.).contains(offset) || values.iter().any(|v| !v.is_finite())
    }) {
        return Err("Invalid PDF gradient stops".into());
    }
    let mut runs: Vec<(f64, [f64; N], [f64; N])> = Vec::new();
    for &(offset, values) in stops {
        if let Some(last) = runs.last_mut() && last.0 == offset {
            last.2 = values;
        } else {
            runs.push((offset, values, values));
        }
    }
    let mut body = String::from("{ ");
    write!(body, "dup {} le {{ ", runs[0].0).unwrap();
    push_constant(&mut body, &runs[0].1);
    body.push_str("} { ");
    emit_endpoint_range(&mut body, &runs, 0);
    body.push_str("} ifelse }");

    let mut range = String::new();
    for channel in 0..N {
        if channel != 0 {
            range.push(' ');
        }
        range.push_str("0 1");
    }
    let object = pdf.add_object(
        format!(
            "<< /FunctionType 4 /Domain [0 1] /Range [{range}] /Length {} >>\nstream\n{body}\nendstream",
            body.len()
        )
        .into_bytes(),
    );
    Ok(format!("{object} 0 R"))
}

fn push_constant<const N: usize>(body: &mut String, values: &[f64; N]) {
    body.push_str("pop");
    for value in values {
        write!(body, " {value}").unwrap();
    }
    body.push(' ');
}

fn push_ramp<const N: usize>(
    body: &mut String,
    left: f64,
    right: f64,
    from: &[f64; N],
    to: &[f64; N],
) {
    write!(body, "{} sub {} div", left, right - left).unwrap();
    for (index, (from, to)) in from.iter().zip(to).enumerate() {
        write!(body, " {index} index {} mul {} add", to - from, from).unwrap();
    }
    write!(body, " {} -1 roll pop ", N + 1).unwrap();
}

fn emit_endpoint_range<const N: usize>(
    body: &mut String,
    runs: &[(f64, [f64; N], [f64; N])],
    index: usize,
) {
    let Some(&(offset, _, last)) = runs.get(index) else {
        return;
    };
    let Some(&(next_offset, next_first, _)) = runs.get(index + 1) else {
        push_constant(body, &last);
        return;
    };
    write!(body, "dup {} lt {{ ", next_offset).unwrap();
    push_ramp(body, offset, next_offset, &last, &next_first);
    write!(body, "}} {{ dup {} eq {{ ", next_offset).unwrap();
    let exact = if index + 1 == runs.len() - 1 {
        &next_first
    } else {
        &runs[index + 1].2
    };
    push_constant(body, exact);
    body.push_str("} { ");
    emit_endpoint_range(body, runs, index + 1);
    body.push_str("} ifelse } ifelse ");
}

pub(super) fn segmented<T: Copy>(
    mut stops: Vec<(f64, T)>,
    mut segment: impl FnMut(T, T) -> Result<String, String>,
) -> Result<String, String> {
    if stops.is_empty() {
        return Err("Missing opacity stop".into());
    }
    if !stops.iter().all(|(o, _)| (0. ..=1.).contains(o)) {
        return Err("Invalid PDF gradient stops".into());
    }
    stops.sort_by(|a, b| a.0.total_cmp(&b.0));
    let first = stops[0];
    let last = *stops.last().unwrap();
    if first.0 > 0. {
        stops.insert(0, (0., first.1));
    }
    if last.0 < 1. {
        stops.push((1., last.1));
    }
    let mut functions = Vec::new();
    let mut bounds = Vec::new();
    // Equal-position stops form a step between two functions. Skip the
    // zero-width interval without discarding either adjoining endpoint.
    for pair in stops.windows(2) {
        let [(a, lo), (b, hi)] = [pair[0], pair[1]];
        if a == b {
            continue;
        }
        if a > b || ![a, b].into_iter().all(|v| (0. ..=1.).contains(&v)) {
            return Err("Invalid PDF gradient stops".into());
        }
        if !functions.is_empty() {
            bounds.push(a.to_string());
        }
        functions.push(segment(lo, hi)?);
    }
    if functions.is_empty() {
        return segment(first.1, last.1);
    }
    if functions.len() == 1 {
        return Ok(functions.pop().unwrap());
    }
    Ok(format!(
        "<< /FunctionType 3 /Domain [0 1] /Functions [{}] /Bounds [{}] /Encode [{}] >>",
        functions.join(" "),
        bounds.join(" "),
        "0 1 ".repeat(functions.len())
    ))
}

fn form(pdf: &mut Pdf, bounds: &str, space: &str, resources: &str, content: &str) -> usize {
    let object = format!(
        "<< /Type /XObject /Subtype /Form /BBox [{bounds}] /Resources << {resources} >> \
         /Group << /S /Transparency /CS {space} /I true /K false >> /Length {} >>\nstream\n{content}\nendstream",
        content.len()
    );
    pdf.add_object(object.into_bytes())
}

pub(super) fn write(
    pdf: &mut Pdf,
    settings: Option<ColorSettings>,
    fonts: Option<&Fonts>,
    doc: &Document,
    node: &Node,
    opacity: f64,
    mask: &Node,
    content: &Node,
) -> Result<(), String> {
    let interval = node.id == content.id && content.children.first() == Some(&mask.id);
    if !interval
        && (content.effects.iter().any(|e| e.visible)
            || content.blend != "normal"
            || doc.mask_child(content).is_some())
    {
        return Err("Use a raster PDF to preserve this combination of effects and Fade".into());
    }
    let paint = mask.fills.first().ok_or("Missing Fade paint")?;
    let bounds = transformed_box(mask.transform, [0., 0., mask.width, mask.height])?;
    let matrix = mask
        .transform
        .concat(Transform([mask.width, 0., 0., mask.height, 0., 0.]))
        .concat(paint.transform.ok_or("Missing Fade transform")?);
    let alpha_function = alpha_function(pdf, paint)?;
    let alpha = shaded_form(
        pdf,
        &bounds,
        "/DeviceGray",
        paint,
        matrix,
        alpha_function,
        String::new(),
    )?;
    let source = capture(pdf, &bounds, |pdf| {
        if interval {
            visit_siblings(pdf, settings, fonts, doc, &node.children[1..], 1.)
        } else {
            visit_body(
                pdf,
                settings,
                fonts,
                doc,
                content,
                1.,
                content.composite_blend(),
            )
        }
    })?;
    write_masked(
        pdf,
        node.transform,
        &node.blend,
        opacity,
        source,
        alpha,
        "Luminosity",
        true,
    )
}

/// Apply the matrix in the content stream. A shading dictionary's
/// coordinates belong to the current space when the sh operator is run.
fn shaded_form(
    pdf: &mut Pdf,
    bounds: &str,
    space: &str,
    paint: &Paint,
    matrix: Transform,
    function: String,
    mut body: String,
) -> Result<usize, String> {
    let (kind, coords) = match paint.kind.as_str() {
        "linear" => (2, "0 0 1 0"),
        "radial" => (3, "0.5 0.5 0 0.5 0.5 0.5"),
        _ => return Err("Unsupported PDF shading".into()),
    };
    let shading = pdf.add_object(format!(
        "<< /ShadingType {kind} /ColorSpace {space} /Coords [{coords}] /Function {function} /Extend [true true] >>"
    ).into_bytes());
    write_transform(&mut body, matrix)?;
    body.push_str("/Fade sh\n");
    Ok(form(
        pdf,
        bounds,
        space,
        &format!("/Shading << /Fade {shading} 0 R >>"),
        &body,
    ))
}

pub(super) enum GradientClip<'a> {
    Fill(&'a super::Path, bool),
    Border(&'a super::Path, f64),
    Contours(&'a [crate::path::Contour]),
}

/// Sketch Classic interpolates all four straight channels. Even a fully
/// transparent stop contributes color. Keep RGB in a vector shading and
/// evaluate alpha independently, rather than baking a bitmap or discarding
/// the RGB value by premultiplying it by zero.
#[allow(clippy::too_many_arguments)]
pub(super) fn write_gradient(
    pdf: &mut Pdf,
    doc: &Document,
    fonts: Option<&Fonts>,
    node: &Node,
    paint: &Paint,
    opacity: f64,
    blend: &str,
    geometry: GradientClip<'_>,
) -> Result<(), String> {
    use crate::scene::GradientInterpolation;
    if paint
        .spread_method
        .is_some_and(|spread| spread != crate::scene::GradientSpread::Pad)
    {
        return Err("Use a raster PDF to preserve gradient spreadMethod".into());
    }
    let strict_sketch = paint.color_interpolation.is_some() || pdf.in_mask || pdf.encoded_p3;
    if doc.color_management.is_some_and(|s| !s.uses_encoded_p3())
        || (strict_sketch
            && (paint.blend != "normal"
                || !matches!(node.blend.as_str(), "normal" | "pass-through")))
    {
        return Err("Use a color-managed raster export for this gradient blend".into());
    }
    let mut stop_list = Vec::with_capacity(paint.stops.len());
    for stop in &paint.stops {
        let (rgb, alpha) = if doc.color_management.is_none() {
            let [r, g, b, a] = crate::color::unmanaged_straight(&stop.color)?;
            ([r, g, b], a)
        } else {
            super::color(doc.color_management, &stop.color, 1.)?
        };
        stop_list.push((stop.offset, (rgb.map(f64::from), f64::from(alpha))));
    }
    stop_list.sort_by(|a, b| a.0.total_cmp(&b.0));
    let colors: Vec<(f64, [f64; 3])> = stop_list.iter().map(|(o, (rgb, _))| (*o, *rgb)).collect();
    let alphas: Vec<(f64, [f64; 1])> = stop_list.iter().map(|(o, (_, a))| (*o, [*a])).collect();
    let unit = paint.transform.unwrap_or_else(|| {
        if paint.kind == "radial" {
            return Transform::default();
        }
        let (s, c) = paint.angle.to_radians().sin_cos();
        let length = c.abs() + s.abs();
        let (x, y) = (c * length, s * length);
        Transform([x, y, -y, x, 0.5 - 0.5 * x, 0.5 - 0.5 * y])
    });
    let matrix = Transform([node.width, 0., 0., node.height, 0., 0.]).concat(unit);
    matrix.inverse()?;
    let mut placement = Transform::default();
    let mut prefix = String::new();
    let mut clip = String::new();
    let area = match geometry {
        GradientClip::Fill(path, evenodd) => {
            super::write_path(&mut clip, path)?;
            clip.push_str(if evenodd { "W* n\n" } else { "W n\n" });
            local_box(doc, node, fonts)?
        }
        GradientClip::Border(path, width) => {
            // Quartz can drop samples at negative form coordinates in a
            // luminosity mask. Shift *both* shadings and the clip by the
            // same whole-point margin, then undo it when drawing the form.
            let margin = width.ceil();
            write_transform(&mut prefix, Transform([1., 0., 0., 1., margin, margin]))?;
            placement = Transform([1., 0., 0., 1., -margin, -margin]);
            clip.push_str(&prefix);
            super::write_path(&mut clip, path)?;
            clip.push_str("W* n\n");
            [0., 0., node.width + 2. * margin, node.height + 2. * margin]
        }
        GradientClip::Contours(contours) => {
            let mut min_x = f64::INFINITY;
            let mut min_y = f64::INFINITY;
            let mut max_x = f64::NEG_INFINITY;
            let mut max_y = f64::NEG_INFINITY;
            for contour in contours {
                for p in &contour.points {
                    min_x = min_x.min(p.x);
                    min_y = min_y.min(p.y);
                    max_x = max_x.max(p.x);
                    max_y = max_y.max(p.y);
                }
            }
            let box_area =
                if min_x.is_finite() && min_y.is_finite() && max_x.is_finite() && max_y.is_finite()
                {
                    [min_x, min_y, max_x, max_y]
                } else {
                    local_box(doc, node, fonts)?
                };
            let shift_x = (-box_area[0]).max(0.).ceil();
            let shift_y = (-box_area[1]).max(0.).ceil();
            if shift_x != 0. || shift_y != 0. {
                write_transform(&mut prefix, Transform([1., 0., 0., 1., shift_x, shift_y]))?;
                placement = Transform([1., 0., 0., 1., -shift_x, -shift_y]);
            }
            clip.push_str(&prefix);
            super::write_contours(&mut clip, contours)?;
            clip.push_str("W n\n");
            [
                box_area[0] + shift_x,
                box_area[1] + shift_y,
                box_area[2] + shift_x,
                box_area[3] + shift_y,
            ]
        }
    };
    let bounds = transformed_box(Transform::default(), area)?;
    let space = pdf.working_color_space()?;
    let ramp = if matches!(
        paint.color_interpolation,
        Some(GradientInterpolation::Oklab | GradientInterpolation::Oklch)
    ) {
        super::gradient::function(pdf, doc.color_management, paint)?
    } else if paint.color_interpolation.is_none() {
        // Premultiplied interpolation agrees with straight RGB + Luminosity
        // SMask when either alpha or color is constant on a segment, or when
        // one endpoint has zero alpha (so the premultiplied ratio keeps the
        // non-zero endpoint's straight color). Reject curved mixed-alpha ramps.
        segmented(stop_list, |(c0, a0), (c1, a1)| {
            let (lo, hi) = if a0 == 0. && a1 == 0. {
                ([0., 0., 0.], [0., 0., 0.])
            } else if a0 > 0. && a1 == 0. {
                (c0, c0)
            } else if a0 == 0. && a1 > 0. {
                (c1, c1)
            } else if (a0 - a1).abs() <= 1e-5 || c0 == c1 {
                (c0, c1)
            } else {
                return Err("Use a raster PDF for premultiplied transparent gradients".into());
            };
            if !lo.into_iter().chain(hi).all(|v| (0. ..=1.).contains(&v)) {
                return Err("Invalid PDF gradient stops".into());
            }
            let lo = lo.map(|v| v.to_string()).join(" ");
            let hi = hi.map(|v| v.to_string()).join(" ");
            Ok(format!(
                "<< /FunctionType 2 /Domain [0 1] /C0 [{lo}] /C1 [{hi}] /N 1 >>"
            ))
        })?
    } else {
        function(pdf, colors)?
    };
    let alpha = function(pdf, alphas)?;
    let source = shaded_form(pdf, &bounds, &space, paint, matrix, ramp, clip)?;
    let alpha = shaded_form(pdf, &bounds, "/DeviceGray", paint, matrix, alpha, prefix)?;
    // visit_body already installed the node's transform.
    write_masked(
        pdf,
        placement,
        if strict_sketch { "normal" } else { blend },
        opacity * paint.opacity,
        source,
        alpha,
        "Luminosity",
        false,
    )
}

fn transformed_box(matrix: Transform, [x, y, right, bottom]: [f64; 4]) -> Result<String, String> {
    // A shape's ramp and its clipped siblings share parent space. The mask
    // itself may have rotation or a reflection, so use all four corners.
    let corners = [(x, y), (right, y), (x, bottom), (right, bottom)]
        .map(|(x, y)| matrix.point(Point::new(x, y)));
    if !corners.iter().all(|p| p.finite()) {
        return Err("Invalid vector mask bounds".into());
    }
    let left = corners
        .map(|p| p.x)
        .into_iter()
        .fold(f64::INFINITY, f64::min);
    let top = corners
        .map(|p| p.y)
        .into_iter()
        .fold(f64::INFINITY, f64::min);
    let right = corners
        .map(|p| p.x)
        .into_iter()
        .fold(f64::NEG_INFINITY, f64::max);
    let bottom = corners
        .map(|p| p.y)
        .into_iter()
        .fold(f64::NEG_INFINITY, f64::max);
    Ok(format!(
        "{} {} {} {}",
        num(left)?,
        num(top)?,
        num(right)?,
        num(bottom)?
    ))
}

/// An ordered mask clips the sibling composite exactly once. Use /Alpha
/// here so dark, saturated, or translucent source material cannot be
/// accidentally interpreted as luminance. A nested Fade still uses gray.
pub(super) fn write_chain(
    pdf: &mut Pdf,
    settings: Option<ColorSettings>,
    fonts: Option<&Fonts>,
    doc: &Document,
    node: &Node,
    opacity: f64,
    mask: &Node,
) -> Result<(), String> {
    if node.children.len() == 1 {
        return Ok(());
    }
    let local = local_box(doc, mask, fonts)?;
    let bounds = transformed_box(mask.transform, local)?;
    let alpha = capture(pdf, &bounds, |pdf| {
        if mask.mask_type.as_deref() == Some("outline") && mask.children.is_empty() {
            visit_node(pdf, settings, fonts, doc, &mask.mask_geometry(false), 1.)
        } else {
            visit_node(pdf, settings, fonts, doc, mask, 1.)
        }
    })?;
    let source = capture(pdf, &bounds, |pdf| {
        visit_siblings(pdf, settings, fonts, doc, &node.children[1..], 1.)
    })?;
    // A Luminance mask samples the mask material's grayscale, not its alpha.
    // Writing /S /Alpha here turned a black luminance mask into a no-op.
    let mode = if mask.mask_type.as_deref() == Some("luminance") {
        "Luminosity"
    } else {
        "Alpha"
    };
    write_masked(
        pdf,
        node.transform,
        &node.blend,
        opacity,
        source,
        alpha,
        mode,
        true,
    )
}

pub(super) fn local_box(
    doc: &Document,
    node: &Node,
    fonts: Option<&Fonts>,
) -> Result<[f64; 4], String> {
    let default_fonts;
    let metrics = if let Some(fonts) = fonts {
        fonts
    } else {
        default_fonts = Fonts::default();
        &default_fonts
    };
    crate::dirty_region::local_render_bounds(doc, node, metrics)
}

// A half-transparent composite must be faded once, even if it contains
// multiple overlapping opaque paints or children.
pub(super) fn write_isolated(
    pdf: &mut Pdf,
    settings: Option<ColorSettings>,
    fonts: Option<&Fonts>,
    doc: &Document,
    node: &Node,
    opacity: f64,
) -> Result<(), String> {
    let bounds = transformed_box(Transform::default(), local_box(doc, node, fonts)?)?;
    let in_mask = pdf.in_mask;
    let source = capture_form(pdf, &bounds, in_mask, |pdf| {
        visit_body(pdf, settings, fonts, doc, node, 1., "normal")
    })?;
    let state = pdf.gstate(opacity, "normal")?;
    draw_form(pdf, node.transform, source, &state)
}

/// Isolate a blended node in a transparency group Form XObject so its own
/// fills, strokes, and children composite with their own blend modes first,
/// and the completed layer then blends onto the parent with `blend`.
pub(super) fn write_isolated_blend(
    pdf: &mut Pdf,
    settings: Option<ColorSettings>,
    fonts: Option<&Fonts>,
    doc: &Document,
    node: &Node,
    opacity: f64,
    blend: &str,
) -> Result<(), String> {
    let bounds = transformed_box(Transform::default(), local_box(doc, node, fonts)?)?;
    let source = capture_form(pdf, &bounds, false, |pdf| {
        visit_body(pdf, settings, fonts, doc, node, 1., "normal")
    })?;
    let state = pdf.gstate(opacity, blend)?;
    draw_form(pdf, node.transform, source, &state)
}

pub(super) fn capture(
    pdf: &mut Pdf,
    bounds: &str,
    paint: impl FnOnce(&mut Pdf) -> Result<(), String>,
) -> Result<usize, String> {
    capture_form(pdf, bounds, true, paint)
}

fn capture_form(
    pdf: &mut Pdf,
    bounds: &str,
    in_mask: bool,
    paint: impl FnOnce(&mut Pdf) -> Result<(), String>,
) -> Result<usize, String> {
    let outer = std::mem::take(&mut pdf.content);
    let was_masked = std::mem::replace(&mut pdf.in_mask, in_mask);
    paint(pdf)?;
    pdf.in_mask = was_masked;
    let body = std::mem::replace(&mut pdf.content, outer);
    let space = pdf.working_color_space()?;
    let used: BTreeSet<&str> = body
        .split_whitespace()
        .filter(|t| t.starts_with('/'))
        .collect();
    let resources = pdf.resource_dictionary(&space, Some(&used));
    Ok(form(pdf, bounds, &space, &resources, &body))
}

#[allow(clippy::too_many_arguments)]
pub(super) fn write_masked(
    pdf: &mut Pdf,
    placement: Transform,
    blend: &str,
    opacity: f64,
    source: usize,
    alpha: usize,
    mode: &str,
    sketch_interval: bool,
) -> Result<(), String> {
    let blend = match blend {
        "normal" | "pass-through" => String::new(),
        blend => {
            let mode = if sketch_interval {
                crate::sketch_masks::interval_blend(blend)
                    .ok_or("Unsupported PDF blend on Sketch mask")?
            } else {
                super::pdf_blend_mode(blend).ok_or_else(|| {
                    format!("Use a raster PDF for unsupported PDF blend mode {blend}")
                })?
            };
            pdf.blend_in_document_space = true;
            format!("/BM /{mode} ")
        }
    };
    pdf.blend_in_document_space = true;
    let gs = pdf.add_object(
        format!(
            "<< /Type /ExtGState /ca {} {blend}/SMask << /S /{mode} /G {alpha} 0 R >> >>",
            num(opacity)?
        )
        .into_bytes(),
    );
    let state_name = format!("/GS{}", pdf.gstate_list.len());
    pdf.gstate_list.push((state_name.clone(), gs));
    draw_form(pdf, placement, source, &state_name)
}

fn draw_form(
    pdf: &mut Pdf,
    placement: Transform,
    source: usize,
    state_name: &str,
) -> Result<(), String> {
    let source_name = format!("/Layer{}", pdf.image_list.len());
    pdf.image_list.push((source_name.clone(), source));
    pdf.content.push_str("q\n");
    write_transform(&mut pdf.content, placement)?;
    let _ = writeln!(pdf.content, "{state_name} gs {source_name} Do\nQ");
    Ok(())
}
