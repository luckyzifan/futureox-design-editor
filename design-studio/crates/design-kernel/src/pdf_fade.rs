//! Vector opacity ramps in PDF. The mask is a DeviceGray shading. The source
//! is one isolated transparency group, so overlapping children and strokes
//! do not accumulate the mask twice. No raster image of the layer is made.
use super::{
    ColorSettings, Document, Fonts, Node, Paint, Pdf, Transform, num, visit_body, write_transform,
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
    if content.effects.iter().any(|e| e.visible)
        || content.blend != "normal"
        || doc.mask_child(content).is_some()
    {
        return Err("Use a raster PDF to preserve this combination of effects and Fade".into());
    }
    let paint = mask.fills.first().ok_or("Missing Fade paint")?;
    let (kind, coords) = match paint.kind.as_str() {
        "linear" => (2, "0 0 1 0"),
        "radial" => (3, "0.5 0.5 0 0.5 0.5 0.5"),
        _ => return Err("Invalid Fade paint".into()),
    };
    let bounds = [
        mask.transform.0[4],
        mask.transform.0[5],
        mask.transform.0[4] + mask.width,
        mask.transform.0[5] + mask.height,
    ]
    .into_iter()
    .map(num)
    .collect::<Result<Vec<_>, _>>()?
    .join(" ");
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
    // Capture this subtree in local coordinates, with its own opacity 1.
    let outer = std::mem::take(&mut pdf.content);
    visit_body(pdf, settings, fonts, doc, content, 1.)?;
    let body = std::mem::replace(&mut pdf.content, outer);
    let srgb = pdf.srgb_color_space()?;
    let used: BTreeSet<&str> = body
        .split_whitespace()
        .filter(|t| t.starts_with('/'))
        .collect();
    let resources = pdf.resource_dictionary(&srgb, Some(&used));
    let source = form(pdf, &bounds, &srgb, &resources, &body);
    let source_name = format!("/Layer{}", pdf.image_list.len());
    pdf.image_list.push((source_name.clone(), source));
    let gs = pdf.add_object(
        format!(
            "<< /Type /ExtGState /ca {} /SMask << /S /Luminosity /G {alpha} 0 R >> >>",
            num(opacity)?
        )
        .into_bytes(),
    );
    let state_name = format!("/GS{}", pdf.gstate_list.len());
    pdf.gstate_list.push((state_name.clone(), gs));
    pdf.content.push_str("q\n");
    write_transform(&mut pdf.content, node.transform)?;
    let _ = writeln!(pdf.content, "{state_name} gs {source_name} Do\nQ");
    Ok(())
}
