use super::Pixel;

pub(super) fn premultiply_byte_color(color: Pixel, opacity: f32) -> Pixel {
    Pixel(
        color.0.map(|v| {
            ((v * 255.).round_ties_even() * opacity.clamp(0., 1.)).round_ties_even() / 255.
        }),
    )
}
