use crate::blend::{Pixel, Surface};

/// Blend a displaced texture result over its original surface with the
/// authored effect blend mode. Normal mode is a bitwise no-op so untinted
/// texture documents retain their exact output.
pub(crate) fn blend_texture(
    original: &Surface,
    textured: Surface,
    mode: &str,
) -> Result<Surface, String> {
    let blend = crate::blend::BlendMode::from_name(mode);
    if blend == crate::blend::BlendMode::Normal {
        return Ok(textured);
    }
    if blend == crate::blend::BlendMode::Other {
        return Err(format!("Unknown blend mode: {mode}"));
    }
    let mut out = textured;
    for (original, pixel) in original.pixels.iter().zip(out.pixels.iter_mut()) {
        *pixel = crate::blend::over_mode(*original, *pixel, blend);
    }
    Ok(out)
}

/// Apply a premultiplied tint atop a material pixel while preserving alpha.
pub(crate) fn tint_atop(pixel: Pixel, tint: Option<Pixel>) -> Pixel {
    let Some(tint) = tint else {
        return pixel;
    };
    let alpha = tint.0[3];
    if alpha <= 0. || pixel.0[3] <= 0. {
        return pixel;
    }
    let inverse = 1. - alpha;
    let da = pixel.0[3];
    Pixel([
        tint.0[0] * da + pixel.0[0] * inverse,
        tint.0[1] * da + pixel.0[1] * inverse,
        tint.0[2] * da + pixel.0[2] * inverse,
        da,
    ])
}
