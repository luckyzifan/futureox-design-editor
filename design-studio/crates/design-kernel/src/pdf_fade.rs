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
        stops.push((stop.offset, alpha));
    }
    let first = *stops.first().ok_or("Missing opacity stop")?;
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
        if a > b || ![a, b, lo, hi].into_iter().all(|v| (0. ..=1.).contains(&v)) {
            return Err("Invalid PDF opacity stops".into());
        }
        if !functions.is_empty() {
            bounds.push(a.to_string());
        }
        functions.push(format!(
            "<< /FunctionType 2 /Domain [0 1] /C0 [{lo}] /C1 [{hi}] /N 1 >>"
        ));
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
    let (kind, coords) = match paint.kind.as_str() {
        "linear" => (2, "0 0 1 0"),
        "radial" => (3, "0.5 0.5 0 0.5 0.5 0.5"),
        _ => return Err("Invalid Fade paint".into()),
    };
    let bounds = transformed_box(mask.transform, [0., 0., mask.width, mask.height])?;
    let matrix = mask
        .transform
        .concat(Transform([mask.width, 0., 0., mask.height, 0., 0.]))
        .concat(paint.transform.ok_or("Missing Fade transform")?);
    let function = alpha_function(paint)?;
    let shading = pdf.add_object(
        format!(
            "<< /ShadingType {kind} /ColorSpace /DeviceGray \
        /Coords [{coords}] /Function {function} /Extend [true true] >>"
        )
        .into_bytes(),
    );
    let mut gray = String::new();
    write_transform(&mut gray, matrix)?;
    gray.push_str("/Fade sh\n");
    let alpha = form(
        pdf,
        &bounds,
        "/DeviceGray",
        &format!("/Shading << /Fade {shading} 0 R >>"),
        &gray,
    );
    let source = capture(pdf, &bounds, |pdf| {
        if interval {
            visit_siblings(pdf, settings, fonts, doc, &node.children[1..], 1.)
        } else {
            visit_body(pdf, settings, fonts, doc, content, 1.)
        }
    })?;
    write_masked(pdf, node, opacity, source, alpha, "Luminosity")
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
    write_masked(pdf, node, opacity, source, alpha, "Alpha")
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
    draw_form(pdf, node, source, &state)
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
    node: &Node,
    opacity: f64,
    source: usize,
    alpha: usize,
    mode: &str,
) -> Result<(), String> {
    let gs = pdf.add_object(
        format!(
            "<< /Type /ExtGState /ca {} /SMask << /S /{mode} /G {alpha} 0 R >> >>",
            num(opacity)?
        )
        .into_bytes(),
    );
    let state_name = format!("/GS{}", pdf.gstate_list.len());
    pdf.gstate_list.push((state_name.clone(), gs));
    draw_form(pdf, node, source, &state_name)
}

fn draw_form(pdf: &mut Pdf, node: &Node, source: usize, state_name: &str) -> Result<(), String> {
    let source_name = format!("/Layer{}", pdf.image_list.len());
    pdf.image_list.push((source_name.clone(), source));
    pdf.content.push_str("q\n");
    write_transform(&mut pdf.content, node.transform)?;
    let _ = writeln!(pdf.content, "{state_name} gs {source_name} Do\nQ");
    Ok(())
}
