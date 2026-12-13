//! PDF 1.7 §3.9.4 calculator functions for Sketch's straight perceptual
//! ramps. Every segment is evaluated in Oklab or Oklch at the reader's
//! resolution. Alpha is an independent luminosity shading in pdf_fade.
use super::{ColorSettings, Node, Paint, Path, Pdf, Stroke, fade::segmented};
use crate::{
    color::ColorSpace,
    gradient_color::{Ramp, cones_to_rgb, lab_to_cones},
    scene::GradientInterpolation,
};
use std::fmt::Write;

/// A rectangular Sketch border uses the layer's gradient coordinates even
/// where its ink extends outside that rectangle. Clip the existing shading
/// to the kernel's two vector contours, without flattening or rebasing it.
pub(super) fn border_path(node: &Node, s: &Stroke) -> Option<Path> {
    let paint = &s.paint;
    if node.kind != "rectangle" || node.width <= 0. || node.height <= 0.
        || !node.children.is_empty() || node.mask || node.network.is_some()
        || node.derived_path.is_some() || node.vector_geometry.is_some()
        || node.vector_brush.is_some() || node.path_offset != 0. || node.boolean_operation.is_some()
        || node.corner_style.is_some() || node.corner_styles.is_some() || node.smoothing != 0.
        || node.radii != [node.radii[0];4]
        || node.effects.iter().any(|e| e.visible) || node.blend != "normal"
        || node.fills.iter().any(|p| p.visible && (p.kind != "solid" || p.blend != "normal"))
        || node.strokes.iter().filter(|s| s.visible).count() != 1
        || node.stroke_weights.is_some() || s.side_weights.is_some()
        || !s.width_profile.is_empty() || !s.dash.is_empty() || s.dash_offset != 0.
        || !crate::stroke::Marker::is_none(&s.start_marker) || !crate::stroke::Marker::is_none(&s.end_marker)
        || s.width <= 0. || s.join != "miter" || s.miter_limit < std::f64::consts::SQRT_2
        || !matches!(s.align.as_str(), "inside" | "outside" | "center")
        || !matches!(paint.kind.as_str(), "linear" | "radial")
        || paint.color_interpolation.is_none() || paint.blend != "normal"
        || !(2..=64).contains(&paint.stops.len())
    {
        return None;
    }
    Some(crate::individual_stroke::band_path(
        node.width, node.height, node.radii, 0., [s.width;4], &s.align, &s.join, 0.,
    ))
}

// Transform three stack operands by a linear map. Evaluating the basis
// vectors uses the same matrix coefficients as the canonical sampler.
fn matrix(code: &mut String, f: impl Fn([f64; 3]) -> [f64; 3], operation: &str) {
    let x = f([1., 0., 0.]);
    let y = f([0., 1., 0.]);
    let z = f([0., 0., 1.]);
    for i in 0..3 {
        // x y z [previous results] -> x y z [previous results] value
        write!(
            code,
            "{} index {} mul {} index {} mul add {} index {} mul add {operation} ",
            i + 2,
            x[i],
            i + 2,
            y[i],
            i + 1,
            z[i]
        )
        .unwrap();
    }
    code.push_str("6 3 roll pop pop pop ");
}

pub(super) fn function(
    pdf: &mut Pdf,
    settings: Option<ColorSettings>,
    paint: &Paint,
) -> Result<String, String> {
    let ramp = Ramp::new(paint, settings)?.ok_or("Missing Sketch interpolation")?;
    let polar = paint.color_interpolation == Some(GradientInterpolation::Oklch);
    let p3 = settings.is_some_and(|s| s.uses_encoded_p3());
    let mut offsets: Vec<f64> = paint.stops.iter().map(|s| s.offset).collect();
    offsets.sort_by(f64::total_cmp);
    let stops = offsets.into_iter().enumerate().map(|(i, o)| (o, i)).collect();
    let mut convert = String::new();
    if polar {
        // L C angle -> L a b. PDF sine/cosine take degrees.
        convert.push_str("2 copy cos mul 3 1 roll sin mul ");
    }
    matrix(&mut convert, lab_to_cones, "dup dup mul mul");
    matrix(
        &mut convert,
        |cones| {
            let rgb = cones_to_rgb(cones);
            if p3 {
                ColorSettings::default().from_working(rgb, ColorSpace::LinearP3)
            } else {
                rgb
            }
        },
        "dup 0.0031308 le { 12.92 mul } { 0.4166666666666667 exp 1.055 mul 0.055 sub } ifelse",
    );
    segmented(stops, |left, right| {
        let (mut a, mut b) = ramp.endpoints(left, right);
        if polar {
            a[2] = a[2].to_degrees();
            b[2] = b[2].to_degrees();
        }
        let mut body = String::from("{ ");
        for i in 0..3 {
            if i < 2 {
                body.push_str("dup ");
            }
            write!(body, "{} mul {} add ", b[i] - a[i], a[i]).unwrap();
            if i < 2 {
                body.push_str("exch ");
            }
        }
        body.push_str(&convert);
        body.push('}');
        // A calculator function is a stream, hence an indirect object even
        // when it is the only segment. All operands are generated numbers.
        let object=pdf.add_object(format!(
            "<< /FunctionType 4 /Domain [0 1] /Range [0 1 0 1 0 1] /Length {} >>\nstream\n{body}\nendstream",
            body.len()
        ).into_bytes());
        Ok(format!("{object} 0 R"))
    })
}
