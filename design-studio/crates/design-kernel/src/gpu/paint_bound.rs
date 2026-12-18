//! Strict bounded-sRGB color predicate shared by GPU support certificates.

/// Return the alpha of a strict bounded sRGB/linear-sRGB color, or `None` when
/// the string is malformed, outside [0, 1], or not in an accepted space.
pub(super) fn bounded_srgb_alpha(value: &str) -> Option<f64> {
    let (space, rgb, alpha) = crate::color::parse(value, crate::color::ColorSpace::Srgb).ok()?;
    (matches!(
        space,
        crate::color::ColorSpace::Srgb | crate::color::ColorSpace::LinearSrgb
    ) && rgb.iter().all(|v| (0. ..=1.).contains(v))
        && (0. ..=1.).contains(&alpha))
    .then_some(alpha)
}

pub(super) fn bounded_srgb(value: &str) -> bool {
    bounded_srgb_alpha(value).is_some()
}
