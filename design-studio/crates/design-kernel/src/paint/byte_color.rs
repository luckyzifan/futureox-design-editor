use super::{GradientCoordinates, Pixel, Point, SharedPaint};

pub(super) fn premultiply_byte_color(color: Pixel, opacity: f32) -> Pixel {
    Pixel(
        color.0.map(|v| {
            ((v * 255.).round_ties_even() * opacity.clamp(0., 1.)).round_ties_even() / 255.
        }),
    )
}

/// Native byte compositing uses the same bounded sRGB parser and alpha
/// order as Sampler::with_sketch_bitmap. The unmanaged parser rejects P3
/// and out-of-range components instead of clipping them to SDR.
pub fn solid_rgba8(color: &str, opacity: f32) -> Result<Pixel, String> {
    let base = crate::color::pixel(None, color, 1.)?;
    Ok(premultiply_byte_color(base, opacity))
}

pub(super) fn byte_gradient(
    coordinates: &GradientCoordinates,
    stops: &[[f32; 4]],
    opacity: f32,
    device: Point,
) -> Option<Pixel> {
    let (left, right, k) = coordinates.locate(device)?;
    let value = if left == right {
        stops[left]
    } else {
        std::array::from_fn(|c| (stops[right][c] - stops[left][c]).mul_add(k, stops[left][c]))
    };
    Some(Pixel(value.map(|v| (v * opacity).round_ties_even() / 255.)))
}

impl SharedPaint<'_> {
    // Interpolate the same quantized stops as the scalar byte painter.
    // Interpolating normalized floats first moves exact half-code ties.
    pub(crate) fn at_rgba8(&self, device: Point) -> Pixel {
        if let Self::Gradient {
            coordinates,
            byte_stops,
            opacity,
            ramp: None,
            ..
        } = self
            && let Some(pixel) = byte_gradient(coordinates, byte_stops, *opacity, device)
        {
            return pixel;
        }
        self.at(device).rgba8_quantized()
    }
}
