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
    for stop in &paint.stops {
        let alpha = crate::color::parse(&stop.color, crate::color::ColorSpace::Srgb)?.2;
        stops.push((stop.offset, [alpha]));
    }
    function(stops)
}

fn function<const N: usize>(stops: Vec<(f64, [f64; N])>) -> Result<String, String> {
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
    let alpha = shaded_form(
        pdf,
        &bounds,
        "/DeviceGray",
        paint,
        matrix,
        alpha_function(paint)?,
        String::new(),
    )?;
    let source = capture(pdf, &bounds, |pdf| {
        if interval {
            visit_siblings(pdf, settings, fonts, doc, &node.children[1..], 1.)
        } else {
            visit_body(pdf, settings, fonts, doc, content, 1.)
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
}

/// Sketch Classic interpolates all four straight channels. Even a fully
/// transparent stop contributes color. Keep RGB in a vector shading and
/// evaluate alpha independently, rather than baking a bitmap or discarding
/// the RGB value by premultiplying it by zero.
pub(super) fn write_gradient(
    pdf: &mut Pdf,
    doc: &Document,
    fonts: Option<&Fonts>,
    node: &Node,
    paint: &Paint,
    opacity: f64,
    geometry: GradientClip<'_>,
) -> Result<(), String> {
    use crate::scene::GradientInterpolation;
    if paint.blend != "normal"
        || !matches!(node.blend.as_str(), "normal" | "pass-through")
        || doc.color_management.is_some_and(|s| !s.uses_encoded_p3())
    {
        return Err("Use a color-managed raster export for this gradient blend".into());
    }
    let mut sorted_stops: Vec<_> = paint.stops.iter().collect();
    sorted_stops.sort_by(|a, b| a.offset.total_cmp(&b.offset));
    let mut colors = Vec::with_capacity(sorted_stops.len());
    let mut alphas = Vec::with_capacity(sorted_stops.len());
    for stop in sorted_stops {
        let (rgb, alpha) = if doc.color_management.is_none() {
            let [r, g, b, a] = crate::color::unmanaged_straight(&stop.color)?;
            ([r, g, b], a)
        } else {
            super::color(doc.color_management, &stop.color, 1.)?
        };
        colors.push((stop.offset, rgb.map(f64::from)));
        alphas.push((stop.offset, [f64::from(alpha)]));
    }
    if paint.color_interpolation.is_none()
        && colors.windows(2).any(|pair| pair[0].1 != pair[1].1)
        && alphas.windows(2).any(|pair| pair[0].1 != pair[1].1)
    {
        return Err("Use a raster PDF for premultiplied transparent gradients".into());
    }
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
    let (path, evenodd, area) = match geometry {
        GradientClip::Fill(path, evenodd) => (path, evenodd, local_box(doc, node, fonts)?),
        GradientClip::Border(path, width) => {
            // Quartz can drop samples at negative form coordinates in a
            // luminosity mask. Shift *both* shadings and the clip by the
            // same whole-point margin, then undo it when drawing the form.
            let margin = width.ceil();
            write_transform(&mut prefix, Transform([1.,0.,0.,1.,margin,margin]))?;
            placement = Transform([1.,0.,0.,1.,-margin,-margin]);
            (path, true, [0.,0.,node.width + 2.*margin, node.height + 2.*margin])
        }
    };
    let bounds = transformed_box(Transform::default(), area)?;
    let mut clip = prefix.clone();
    super::write_path(&mut clip, path)?;
    clip.push_str(if evenodd { "W* n\n" } else { "W n\n" });
    let space = pdf.working_color_space()?;
    let ramp = if matches!(
        paint.color_interpolation,
        Some(GradientInterpolation::Oklab | GradientInterpolation::Oklch)
    ) {
        super::gradient::function(pdf, doc.color_management, paint)?
    } else {
        function(colors)?
    };
    let source = shaded_form(pdf, &bounds, &space, paint, matrix, ramp, clip)?;
    let alpha = shaded_form(
        pdf,
        &bounds,
        "/DeviceGray",
        paint,
        matrix,
        function(alphas)?,
        prefix,
    )?;
    // visit_body already installed the node's transform.
    write_masked(
        pdf,
        placement,
        "normal",
        opacity * paint.opacity,
        source,
        alpha,
        "Luminosity",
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
        visit_node(pdf, settings, fonts, doc, mask, 1.)
    })?;
    let source = capture(pdf, &bounds, |pdf| {
        visit_siblings(pdf, settings, fonts, doc, &node.children[1..], 1.)
    })?;
    write_masked(
        pdf,
        node.transform,
        &node.blend,
        opacity,
        source,
        alpha,
        "Alpha",
    )
}

fn local_box(doc: &Document, node: &Node, fonts: Option<&Fonts>) -> Result<[f64; 4], String> {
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
    let source = capture(pdf, &bounds, |pdf| {
        visit_body(pdf, settings, fonts, doc, node, 1.)
    })?;
    let state = pdf.gstate(opacity, "normal")?;
    draw_form(pdf, node.transform, source, &state)
}

fn capture(
    pdf: &mut Pdf,
    bounds: &str,
    paint: impl FnOnce(&mut Pdf) -> Result<(), String>,
) -> Result<usize, String> {
    let outer = std::mem::take(&mut pdf.content);
    let was_masked = std::mem::replace(&mut pdf.in_mask, true);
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

fn write_masked(
    pdf: &mut Pdf,
    placement: Transform,
    blend: &str,
    opacity: f64,
    source: usize,
    alpha: usize,
    mode: &str,
) -> Result<(), String> {
    let blend = match blend {
        "normal" | "pass-through" => String::new(),
        blend => {
            let mode = crate::sketch_masks::interval_blend(blend)
                .ok_or("Unsupported PDF blend on Sketch mask")?;
            pdf.blend_in_document_space = true;
            format!("/BM /{mode} ")
        }
    };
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
