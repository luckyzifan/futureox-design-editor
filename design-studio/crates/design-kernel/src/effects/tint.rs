use crate::blend::{BlendMode, Pixel, Surface};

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
    tint.map_or(pixel, |tint| pixel.tint_atop(tint, BlendMode::Normal))
}
