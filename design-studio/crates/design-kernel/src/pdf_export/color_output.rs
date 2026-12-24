//! Straight RGB components for PDF painting operators. A Display P3 document
//! writes encoded Display P3 samples and embeds the Display P3 ICC profile in
//! both compositing modes; linear compositing converts from the linear working
//! space instead of silently clipping the wider gamut to sRGB.
use super::ColorSettings;
use crate::color::{ColorOutput, ColorSpace, ToneMap};

pub(super) fn outputs_display_p3(settings: Option<ColorSettings>) -> bool {
    settings.is_some_and(|s| s.uses_encoded_p3() || s.document_space == ColorSpace::DisplayP3)
}

fn bounded_display_p3(mut rgb: [f32; 3]) -> Result<[f32; 3], String> {
    if !rgb
        .iter()
        .all(|v| v.is_finite() && (-1e-5..=1.00001).contains(v))
    {
        return Err("HDR or extended-range colors require an explicit raster encoding".into());
    }
    for channel in &mut rgb {
        *channel = channel.clamp(0., 1.);
    }
    Ok(rgb)
}

/// Straight sRGB or Display P3 components in [0, 1], applying the
/// managed-document conversion the CPU renderer uses; unmanaged hex is already
/// sRGB.
pub(super) fn color(
    settings: Option<ColorSettings>,
    value: &str,
    opacity: f32,
) -> Result<([f32; 3], f32), String> {
    if let Some(s) = settings.filter(|s| outputs_display_p3(Some(*s))) {
        if s.uses_encoded_p3() {
            let (space, rgb, alpha) = crate::color::parse(value, s.document_space)?;
            if !matches!(space, ColorSpace::DisplayP3 | ColorSpace::Srgb)
                || rgb.iter().any(|v| !(0. ..=1.).contains(v))
            {
                return Err(
                    "HDR or extended-range colors require an explicit raster encoding".into(),
                );
            }
            // Convert only tagged sRGB inputs. Untagged hex channels in a
            // Sketch P3 document already belong to the P3 working space.
            let working = s.to_working(rgb, space);
            return Ok((working.map(|v| v as f32), alpha as f32 * opacity));
        }
        // Linear compositing in a Display P3 document works in linear sRGB;
        // project straight working components back into encoded Display P3.
        let pixel = s.parse(value, 1.)?;
        let output = s.output(
            pixel,
            ColorOutput {
                space: ColorSpace::DisplayP3,
                tone_map: ToneMap::None,
            },
        );
        let rgb = bounded_display_p3([output[0], output[1], output[2]])?;
        return Ok((rgb, output[3].clamp(0., 1.) * opacity));
    }
    let pixel = crate::color::pixel(settings, value, opacity)?;
    let straight = settings.map_or_else(
        || {
            let rgb = pixel.rgb();
            [rgb[0], rgb[1], rgb[2], pixel.0[3]]
        },
        |s| s.output(pixel, crate::color::ColorOutput::default()),
    );
    Ok((
        [straight[0], straight[1], straight[2]].map(|v| v.clamp(0., 1.)),
        straight[3].clamp(0., 1.),
    ))
}
