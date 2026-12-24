//! Vector opacity ramps in PDF. The mask is a DeviceGray shading. The source
//! is one isolated transparency group, so overlapping children and strokes
//! do not accumulate the mask twice. No raster image of the layer is made.
use super::{
    ColorSettings, Document, Fonts, Node, Paint, Pdf, Point, Transform, num, visit_body,
    visit_node, visit_siblings, write_transform,
};
use std::{collections::BTreeSet, fmt::Write};

fn alpha_function(paint: &Paint) -> Result<String, String> {
    let mut stops = Vec::with_capacity(paint.stops.len() + 2);
    for stop in crate::gradient_color::sorted_stops(&paint.stops) {
        let alpha = crate::color::parse(&stop.color, crate::color::ColorSpace::Srgb)?.2;
        stops.push((stop.offset + 0.0, [alpha]));
    }
    function(stops)
}

fn function<const N: usize>(stops: Vec<(f64, [f64; N])>) -> Result<String, String> {
    function_on_domain(stops, [0., 1.])
}

fn function_on_domain<const N: usize>(
    stops: Vec<(f64, [f64; N])>,
    domain: [f64; 2],
) -> Result<String, String> {
    segmented_domain(stops, domain, |lo, hi| {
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

pub(super) fn segmented<T: Copy>(
    stops: Vec<(f64, T)>,
    segment: impl FnMut(T, T) -> Result<String, String>,
) -> Result<String, String> {
    segmented_domain(stops, [0., 1.], segment)
}

pub(super) fn segmented_domain<T: Copy>(
    mut stops: Vec<(f64, T)>,
    [lo_bound, hi_bound]: [f64; 2],
    mut segment: impl FnMut(T, T) -> Result<String, String>,
) -> Result<String, String> {
    if !lo_bound.is_finite() || !hi_bound.is_finite() || lo_bound >= hi_bound {
        return Err("Invalid PDF gradient domain".into());
    }
    let domain = lo_bound..=hi_bound;
    if stops.is_empty() {
        return Err("Missing opacity stop".into());
    }
    if !stops.iter().all(|(o, _)| domain.contains(o)) {
        return Err("Invalid PDF gradient stops".into());
    }
    stops.sort_by(|a, b| a.0.total_cmp(&b.0));
    let first = stops[0];
    let last = *stops.last().unwrap();
    if first.0 > lo_bound {
        stops.insert(0, (lo_bound, first.1));
    }
    if last.0 < hi_bound {
        stops.push((hi_bound, last.1));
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
        if a > b || ![a, b].into_iter().all(|v| domain.contains(&v)) {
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
    if functions.len() == 1 && lo_bound == 0. && hi_bound == 1. {
        return Ok(functions.pop().unwrap());
    }
    Ok(format!(
        "<< /FunctionType 3 /Domain [{lo_bound} {hi_bound}] /Functions [{}] /Bounds [{}] /Encode [{}] >>",
        functions.join(" "),
        bounds.join(" "),
        "0 1 ".repeat(functions.len())
    ))
}

fn form(
    pdf: &mut Pdf,
    bounds: &str,
    space: &str,
    resources: &str,
    content: &str,
    isolated: bool,
) -> usize {
    let i_flag = if isolated { "true" } else { "false" };
    let object = format!(
        "<< /Type /XObject /Subtype /Form /BBox [{bounds}] /Resources << {resources} >> \
         /Group << /S /Transparency /CS {space} /I {i_flag} /K false >> /Length {} >>\nstream\n{content}\nendstream",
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
    let alpha = shaded_form(
        pdf,
        &bounds,
        "/DeviceGray",
        (paint.kind.as_str(), false),
        matrix,
        alpha_function(paint)?,
        String::new(),
    )?;
    let source = capture_form_at(pdf, node.transform, &bounds, true, true, |pdf| {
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
        MaskedForms { source, alpha },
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
    geometry: (&str, bool),
    matrix: Transform,
    function: String,
    mut body: String,
) -> Result<usize, String> {
    let (kind, coords, domain) = match geometry {
        ("linear", false) => (2, "0 0 1 0", ""),
        ("linear", true) => (2, "0 0 2 0", " /Domain [0 2]"),
        ("radial", false) => (3, "0.5 0.5 0 0.5 0.5 0.5", ""),
        _ => return Err("Unsupported PDF shading".into()),
    };
    let shading = pdf.add_object(format!(
        "<< /ShadingType {kind} /ColorSpace {space} /Coords [{coords}]{domain} /Function {function} /Extend [true true] >>"
    ).into_bytes());
    write_transform(&mut body, matrix)?;
    body.push_str("/Fade sh\n");
    Ok(form(
        pdf,
        bounds,
        space,
        &format!("/Shading << /Fade {shading} 0 R >>"),
        &body,
        true,
    ))
}

fn explicit_rgb_pad(pdf: &Pdf, settings: Option<ColorSettings>, paint: &Paint) -> bool {
    paint.color_interpolation == Some(crate::scene::GradientInterpolation::Rgb)
        && paint.kind == "linear"
        && paint.transform.is_some()
        && paint
            .spread_method
            .is_none_or(|s| s == crate::scene::GradientSpread::Pad)
        && settings.is_none()
        && !pdf.in_mask
        && !pdf.encoded_p3
}

pub(super) fn coverage_alpha(
    settings: Option<ColorSettings>,
    layer_opacity: f64,
    paint: &Paint,
) -> Result<f64, String> {
    let alpha = super::paint_color_alpha(settings, paint)?;
    Ok((layer_opacity * paint.opacity * f64::from(alpha)).clamp(0., 1.))
}

pub(super) fn fill_coverage_alpha(
    pdf: &Pdf,
    settings: Option<ColorSettings>,
    layer_opacity: f64,
    paint: &Paint,
    allow_terminal_alpha: bool,
) -> Result<f64, String> {
    // At t=0 throughout the stop list, explicit RGB Pad selects the last
    // authored stop everywhere. Its RGB is already used by gradient_solid.
    if allow_terminal_alpha
        && explicit_rgb_pad(pdf, settings, paint)
        && paint.stops.len() > 1
        && paint.stops.iter().all(|stop| stop.offset == 0.)
    {
        let last = paint.stops.last().expect("stops checked");
        let alpha = super::color(settings, &last.color, 1.)?.1;
        return Ok((layer_opacity * paint.opacity * f64::from(alpha)).clamp(0., 1.));
    }
    coverage_alpha(settings, layer_opacity, paint)
}

pub(super) fn requires_gradient_fill(
    pdf: &Pdf,
    settings: Option<ColorSettings>,
    paint: &Paint,
) -> Result<bool, String> {
    // An entire run at t=1 has two visible sides. Do not collapse it to
    // its last color before the color and opacity shadings are constructed.
    if explicit_rgb_pad(pdf, settings, paint)
        && paint.stops.iter().all(|s| s.offset == 1.)
        && paint
            .stops
            .first()
            .zip(paint.stops.last())
            .is_some_and(|(a, b)| a.color != b.color)
    {
        return Ok(true);
    }
    Ok(super::gradient_solid(settings, paint)?.is_none()
        && (paint.color_interpolation.is_some()
            || pdf.in_mask
            || pdf.encoded_p3
            || super::paint_has_varying_alpha(settings, paint)?))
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
pub(super) struct PaintComposite<'a> {
    pub opacity: f64,
    pub blend: &'a str,
}

pub(super) fn write_gradient(
    pdf: &mut Pdf,
    doc: &Document,
    fonts: Option<&Fonts>,
    node: &Node,
    paint: &Paint,
    PaintComposite { opacity, blend }: PaintComposite<'_>,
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
    // Explicit RGB's old /Extend uses the last positive-width segment's
    // interior limit. A repeated stop at 1 instead needs the final authored
    // color outside the domain. Extend the color and mask together while
    // preserving the first 1 stop for the interior interval.
    let right_pad_endpoint = if matches!(&geometry, GradientClip::Fill(..))
        && explicit_rgb_pad(pdf, doc.color_management, paint)
    {
        stop_list.split_last().and_then(|(last, earlier)| {
            let &(offset, (rgb, alpha)) = last;
            let interior = earlier.iter().rev().take_while(|s| s.0 == 1.).last();
            (offset == 1.
                && interior.is_some_and(|(_, (other, other_alpha))| {
                    *other != rgb || *other_alpha != alpha
                }))
            .then_some((rgb, alpha))
        })
    } else {
        None
    };
    let mut colors: Vec<(f64, [f64; 3])> =
        stop_list.iter().map(|(o, (rgb, _))| (*o, *rgb)).collect();
    let mut alphas: Vec<(f64, [f64; 1])> = stop_list.iter().map(|(o, (_, a))| (*o, [*a])).collect();
    let domain = if let Some((rgb, a)) = right_pad_endpoint {
        colors.push((2., rgb));
        alphas.push((2., [a]));
        [0., 2.]
    } else {
        [0., 1.]
    };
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
        function_on_domain(colors, domain)?
    };
    let shading = (paint.kind.as_str(), right_pad_endpoint.is_some());
    let source = shaded_form(pdf, &bounds, &space, shading, matrix, ramp, clip)?;
    let alpha = shaded_form(
        pdf,
        &bounds,
        "/DeviceGray",
        shading,
        matrix,
        function_on_domain(alphas, domain)?,
        prefix,
    )?;
    // visit_body already installed the node's transform.
    write_masked(
        pdf,
        placement,
        if strict_sketch { "normal" } else { blend },
        opacity * paint.opacity,
        MaskedForms { source, alpha },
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
    let alpha = capture_form_at(pdf, node.transform, &bounds, true, true, |pdf| {
        if mask.mask_type.as_deref() == Some("outline") && mask.children.is_empty() {
            visit_node(pdf, settings, fonts, doc, &mask.mask_geometry(false), 1.)
        } else {
            visit_node(pdf, settings, fonts, doc, mask, 1.)
        }
    })?;
    let source = capture_form_at(pdf, node.transform, &bounds, true, true, |pdf| {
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
        MaskedForms { source, alpha },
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

// A half-transparent composite (or an isolated `normal` group with blended
// descendants) must composite in a transparency group Form XObject so opacity
// applies once and `normal` (/I true) vs `pass-through` (/I false) isolation
// matches ISO 32000-1 §11.4.3.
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
    let isolated = node.blend != "pass-through";
    let source = capture_form_at(pdf, node.transform, &bounds, in_mask, isolated, |pdf| {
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
    let source = capture_form_at(pdf, node.transform, &bounds, false, true, |pdf| {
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
    capture_form(pdf, bounds, true, true, paint)
}

/// Collect form contents under the same CTM that `draw_form` installs for
/// its placement, so nested link annotations inherit the container transform.
fn capture_form_at(
    pdf: &mut Pdf,
    placement: Transform,
    bounds: &str,
    in_mask: bool,
    isolated: bool,
    paint: impl FnOnce(&mut Pdf) -> Result<(), String>,
) -> Result<usize, String> {
    let outer = pdf.ctm;
    pdf.ctm = outer.concat(placement);
    let result = capture_form(pdf, bounds, in_mask, isolated, paint);
    pdf.ctm = outer;
    result
}

fn capture_form(
    pdf: &mut Pdf,
    bounds: &str,
    in_mask: bool,
    isolated: bool,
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
    Ok(form(pdf, bounds, &space, &resources, &body, isolated))
}

pub(super) struct MaskedForms {
    pub source: usize,
    pub alpha: usize,
}

pub(super) fn write_masked(
    pdf: &mut Pdf,
    placement: Transform,
    blend: &str,
    opacity: f64,
    MaskedForms { source, alpha }: MaskedForms,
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
