use super::sketch_styles::{SKETCH_FADE, restore_fade};
use crate::scene::Paint;
use serde_json::{Value, json};

/// Convert a non-orthogonal radial UV transform to equivalent principal axes
/// in physical layer coordinates. A radial sampler depends on A Aᵀ, so the
/// right singular rotation is irrelevant; preserve the original center.
/// Already-orthogonal or degenerate transforms keep the existing export path.
pub(super) fn radial_principal_axes(
    matrix: [f64; 6],
    size: [f64; 2],
) -> Option<([f64; 2], [f64; 2], f64)> {
    let [a, b, c, d, tx, ty] = matrix;
    let [w, h] = size;
    if !matrix.iter().chain(size.iter()).all(|v| v.is_finite()) || w <= 0. || h <= 0. {
        return None;
    }
    let (x, y, z, t) = (a * w, b * h, c * w, d * h);
    let scale = x.abs().max(y.abs()).max(z.abs()).max(t.abs());
    if !scale.is_finite() || scale == 0. {
        return None;
    }
    let (x, y, z, t) = (x / scale, y / scale, z / scale, t / scale);
    let first = x.hypot(y);
    let second = z.hypot(t);
    if first == 0. || second == 0. || (x * z + y * t).abs() <= 1e-12 * first * second {
        return None;
    }
    let xx = x * x + z * z;
    let yy = y * y + t * t;
    let xy = x * y + z * t;
    let major_squared = (xx + yy + (xx - yy).hypot(2. * xy)) * 0.5;
    let ratio = (x * t - y * z).abs() / major_squared;
    if !ratio.is_finite() || ratio <= 1e-12 {
        return None;
    }
    let angle = 0.5 * (2. * xy).atan2(xx - yy);
    let (sin, cos) = angle.sin_cos();
    let radius = 0.5 * scale * major_squared.sqrt();
    let center = [tx + (a + c) * 0.5, ty + (b + d) * 0.5];
    let edge = [center[0] + radius * cos / w, center[1] + radius * sin / h];
    if !center.iter().chain(edge.iter()).all(|v| v.is_finite()) {
        return None;
    }
    Some((center, edge, ratio))
}

fn color_space_css_name(space: crate::color::ColorSpace) -> Option<&'static str> {
    match space {
        crate::color::ColorSpace::Srgb => Some("srgb"),
        crate::color::ColorSpace::DisplayP3 => Some("display-p3"),
        crate::color::ColorSpace::LinearSrgb => Some("srgb-linear"),
        crate::color::ColorSpace::LinearP3 => Some("display-p3-linear"),
        crate::color::ColorSpace::Rec2020 => Some("rec2020"),
        crate::color::ColorSpace::LinearRec2020 => Some("rec2100-linear"),
        crate::color::ColorSpace::Pq => Some("rec2100-pq"),
        crate::color::ColorSpace::Hlg => Some("rec2100-hlg"),
        crate::color::ColorSpace::A98 => Some("a98-rgb"),
        crate::color::ColorSpace::ProPhoto => Some("prophoto-rgb"),
        crate::color::ColorSpace::XyzD50 => Some("xyz-d50"),
        crate::color::ColorSpace::XyzD65 => Some("xyz-d65"),
    }
}

/// Interpolate two straight stop colors for a boundary stop inserted by
/// angular-gradient rotation. Classic gradients interpolate straight encoded
/// channels with alpha separately, matching the kernel's stop sampler.
fn interpolate_stop_color(
    left: &str,
    right: &str,
    amount: f64,
    default_space: crate::color::ColorSpace,
) -> Option<String> {
    let (left_space, left_rgb, left_alpha) = crate::color::parse(left, default_space).ok()?;
    let (right_space, right_rgb, right_alpha) = crate::color::parse(right, default_space).ok()?;
    if left_space != right_space {
        return None;
    }
    let rgb: [f64; 3] = std::array::from_fn(|index| {
        left_rgb[index] + (right_rgb[index] - left_rgb[index]) * amount
    });
    let alpha = left_alpha + (right_alpha - left_alpha) * amount;
    let name = color_space_css_name(left_space)?;
    let format = |value: f64| {
        let value = if value == 0. { 0. } else { value };
        format!("{value}")
    };
    Some(format!(
        "color({name} {} {} {} / {})",
        format(rgb[0]),
        format(rgb[1]),
        format(rgb[2]),
        format(alpha)
    ))
}

/// Color of a gradient stop ramp at `t`, matching the sorted stop list and
/// later-coincident-stop precedence used by the kernel sampler.
fn stop_color_at(
    stops: &[crate::scene::Stop],
    t: f64,
    default_space: crate::color::ColorSpace,
) -> String {
    let ordered = crate::gradient_color::sorted_stops(stops);
    let Some(first) = ordered.first() else {
        return "#000000".into();
    };
    if t <= first.offset {
        return first.color.clone();
    }
    let last = *ordered.last().expect("nonempty stops");
    if t >= last.offset {
        return last.color.clone();
    }
    let right = ordered.partition_point(|stop| stop.offset <= t);
    if right == 0 || right >= ordered.len() {
        return last.color.clone();
    }
    let left = right - 1;
    let a = ordered[left];
    let b = ordered[right];
    let span = b.offset - a.offset;
    if span <= 1e-15 {
        return b.color.clone();
    }
    let amount = ((t - a.offset) / span).clamp(0., 1.);
    interpolate_stop_color(&a.color, &b.color, amount, default_space)
        .unwrap_or_else(|| a.color.clone())
}

/// Rotate an angular ramp by `angle / 360` around the circle. Sketch ignores
/// `from`/`to` for `gradientType: 2` and sweeps strictly from three o'clock
/// according to stop positions, while the kernel evaluates
/// `(angle - paint.angle) mod 360`. Stops therefore shift clockwise by
/// `angle / 360`; cyclic wrap inserts seam/boundary stops so the rotated ramp
/// remains exact on both sides of the circle cut.
pub(super) fn rotated_angular_stops(
    paint: &Paint,
    default_space: crate::color::ColorSpace,
) -> Vec<(f64, String)> {
    let shift = (paint.angle / 360.).rem_euclid(1.);
    if !shift.is_finite() || shift.abs() <= 1e-12 || paint.stops.is_empty() {
        return paint
            .stops
            .iter()
            .map(|stop| (stop.offset, stop.color.clone()))
            .collect();
    }
    let ordered = crate::gradient_color::sorted_stops(&paint.stops);
    let mut mapped: Vec<(f64, u8, usize, String)> = Vec::new();
    for (sequence, stop) in ordered.iter().enumerate() {
        let unwrapped = stop.offset + shift;
        let (offset, priority) = if unwrapped > 1. + 1e-12 {
            (unwrapped - 1., 0)
        } else {
            (unwrapped.clamp(0., 1.), 1)
        };
        mapped.push((offset, priority, sequence, stop.color.clone()));
    }
    let boundary_t = (-shift).rem_euclid(1.);
    let boundary_color = stop_color_at(&paint.stops, boundary_t, default_space);
    if !mapped.iter().any(|(offset, ..)| offset.abs() <= 1e-12) {
        mapped.push((0., 2, 0, boundary_color.clone()));
    }
    if !mapped
        .iter()
        .any(|(offset, ..)| (offset - 1.).abs() <= 1e-12)
    {
        mapped.push((1., 2, 0, boundary_color));
    }
    mapped.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)).then(a.2.cmp(&b.2)));
    let mut out: Vec<(f64, String)> = Vec::with_capacity(mapped.len());
    for (offset, _, _, color) in mapped {
        if let Some((last_offset, last_color)) = out.last()
            && (last_offset - offset).abs() <= 1e-12
            && last_color == &color
        {
            continue;
        }
        out.push((offset, color));
    }
    out
}

pub(super) fn export_gradient_stops(
    paint: &Paint,
    settings: super::ColorSettings,
) -> super::Result<Vec<Value>> {
    if paint.kind == "angular" {
        rotated_angular_stops(paint, settings.document_space)
            .into_iter()
            .map(|(offset, color)| {
                Ok(json!({
                    "_class": "gradientStop", "position": offset,
                    "color": super::sketch_export::hex_to_rgba(&color, 1.0, settings)?
                }))
            })
            .collect()
    } else {
        paint
            .stops
            .iter()
            .map(|s| {
                Ok(json!({
                    "_class": "gradientStop", "position": s.offset,
                    "color": super::sketch_export::hex_to_rgba(&s.color, 1.0, settings)?
                }))
            })
            .collect()
    }
}

/// Apply a shared style's Sketch Fade from the canonical model table, with a
/// legacy fidelity fallback for older documents that stored the raw native
/// `{isProgressive, gradient}` payload.
pub(super) fn apply_shared_style_fade(
    object: &mut Value,
    system: &crate::design_system::DesignSystem,
    style_id: &str,
) {
    let shared_context = system
        .sketch_containers
        .get("sharedStyleContext")
        .and_then(Value::as_object)
        .and_then(|table| table.get(style_id))
        .and_then(Value::as_object);
    let shared_fade = system
        .sketch_containers
        .get("sharedStyleFades")
        .and_then(Value::as_object)
        .map(|fades| fades.get(style_id))
        .unwrap_or_else(|| {
            system
                .sketch_containers
                .get("sharedStyleFidelity")
                .and_then(|styles| styles.get(style_id))
                .and_then(|fidelity| fidelity.get(SKETCH_FADE))
        });
    if shared_context.is_none() && shared_fade.is_none() {
        return;
    }
    let context = &mut object["value"]["contextSettings"];
    if !context.is_object() {
        *context = json!({"_class":"graphicsContextSettings","blendMode":0,"opacity":1.});
    }
    if let Some(ctx) = shared_context {
        if let Some(op) = ctx.get("opacity").and_then(Value::as_f64).filter(|v| v.is_finite()) {
            context["opacity"] = json!(op.clamp(0., 1.));
        }
        if let Some(blend) = ctx.get("blend").and_then(Value::as_str) {
            context["blendMode"] = json!(super::sketch_styles::blend_code(blend));
        }
    }
    let Some(fade) = shared_fade else { return };
    if let Ok(model) = serde_json::from_value::<crate::sketch_fade::Fade>(fade.clone()) {
        model.write(context);
    } else {
        restore_fade(context, fade);
    }
}

#[cfg(test)]
mod radial_principal_tests {
    use super::radial_principal_axes;
    fn distance(m: [f64;6], x:f64, y:f64) -> f64 {
        let [a,b,c,d,tx,ty] = m;
        let det=a*d-b*c;
        let (p,q)=(x-tx,y-ty);
        ((d*p-c*q)/det-0.5).hypot((-b*p+a*q)/det-0.5)
    }
    #[test]
    fn radial_equal_distance() {
        let mut seed=19273u32;
        let mut random=||{seed=seed.wrapping_mul(1664525).wrapping_add(1013904223); f64::from(seed)/4294967296.};
        let mut count=0;
        let mut max=0.0f64;
        while count<1000 {
            let (a,b,c,d)=(random()*6.-3.,random()*6.-3.,random()*6.-3.,random()*6.-3.);
            if (a*d-b*c).abs()<0.02 {continue;}
            let m=[a,b,c,d,random(),random()];
            let (w,h)=(5.+1000.*random(),5.+1000.*random());
            let Some((center,edge,ratio))=radial_principal_axes(m,[w,h]) else {continue;};
            let (ax,ay)=(2.*(edge[0]-center[0]),2.*(edge[1]-center[1]));
            let (bx,by)=(-ay*h/w*ratio,ax*w/h*ratio);
            let candidate=[ax,ay,bx,by,center[0]-(ax+bx)*0.5,center[1]-(ay+by)*0.5];
            for _ in 0..20 {let (x,y)=(random(),random());max=max.max((distance(m,x,y)-distance(candidate,x,y)).abs());}
            count+=1;
        }
        println!("RUST_PRINCIPAL_MATRIX count={count} max={max}");
        assert!(max<1e-8);
    }
    #[test]
    fn orthogonal_and_degenerate_keep_existing_path(){
        assert!(radial_principal_axes([1.,0.,0.,2.,0.,0.],[100.,100.]).is_none());
        assert!(radial_principal_axes([0.,0.,0.,0.,0.,0.],[100.,100.]).is_none());
        assert!(radial_principal_axes([1.,1.,1.,1.,0.,0.],[100.,100.]).is_none());
        assert!(radial_principal_axes([1.,0.,1.,1.,0.,0.],[0.,100.]).is_none());
    }
}
