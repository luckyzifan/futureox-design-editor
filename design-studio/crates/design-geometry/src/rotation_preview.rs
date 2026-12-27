//! Whether a rotation preview may be drawn from the object's own paint.
//! A framebuffer crop is not that paint: encoded alpha already mixed the
//! background in, and a viewport slice cannot supply pixels that rotate in
//! from outside the screen.

/// `#RRGGBB` is opaque. `#RRGGBBAA` is opaque only when the alpha byte is 255.
/// Any other spelling is not treated as an opaque screenshot source.
pub fn color_fully_opaque(color: &str, opacity: f64) -> bool {
    if !opacity.is_finite() || opacity < 1. - 1e-9 || opacity > 1. + 1e-9 {
        return false;
    }
    let digits = match color.strip_prefix('#') {
        Some(rest) => rest,
        None => return false,
    };
    if digits.len() != 6 && digits.len() != 8 || !digits.chars().all(|c| c.is_ascii_hexdigit()) {
        return false;
    }
    if digits.len() == 6 {
        return true;
    }
    match u32::from_str_radix(&digits[6..8], 16) {
        Ok(255) => true,
        _ => false,
    }
}

/// Y-down clockwise rotation around `center`, matching [`crate::figma_rotation`].
pub fn rotate_point(x: f64, y: f64, center: (f64, f64), degrees: f64) -> Option<(f64, f64)> {
    if ![x, y, center.0, center.1, degrees].iter().all(|v| v.is_finite()) {
        return None;
    }
    Some(rotate_with_basis((x, y), center, degrees.to_radians().sin_cos()))
}

fn rotate_with_basis((x, y): (f64, f64), center: (f64, f64), (sin, cos): (f64, f64)) -> (f64, f64) {
    let dx = x - center.0;
    let dy = y - center.1;
    (cos * dx - sin * dy + center.0, sin * dx + cos * dy + center.1)
}

fn rect_contains(rect: (f64, f64, f64, f64), point: (f64, f64), eps: f64) -> bool {
    point.0 >= rect.0 - eps
        && point.1 >= rect.1 - eps
        && point.0 <= rect.0 + rect.2 + eps
        && point.1 <= rect.1 + rect.3 + eps
}

fn clip_edge(input: &[(f64, f64)], inside: impl Fn((f64, f64)) -> bool, intersect: impl Fn((f64, f64), (f64, f64)) -> (f64, f64)) -> Vec<(f64, f64)> {
    let mut output = Vec::new();
    if input.is_empty() {
        return output;
    }
    let mut previous = *input.last().unwrap();
    let mut previous_in = inside(previous);
    for &current in input {
        let current_in = inside(current);
        if current_in {
            if !previous_in {
                output.push(intersect(previous, current));
            }
            output.push(current);
        } else if previous_in {
            output.push(intersect(previous, current));
        }
        previous = current;
        previous_in = current_in;
    }
    output
}

fn intersect_x(a: (f64, f64), b: (f64, f64), x: f64) -> (f64, f64) {
    let t = if (b.0 - a.0).abs() < 1e-15 { 0. } else { (x - a.0) / (b.0 - a.0) };
    (x, a.1 + t * (b.1 - a.1))
}

fn intersect_y(a: (f64, f64), b: (f64, f64), y: f64) -> (f64, f64) {
    let t = if (b.1 - a.1).abs() < 1e-15 { 0. } else { (y - a.1) / (b.1 - a.1) };
    (a.0 + t * (b.0 - a.0), y)
}

/// `subject` clipped to an axis-aligned rectangle.
fn clip_rect(subject: &[(f64, f64)], rect: (f64, f64, f64, f64)) -> Vec<(f64, f64)> {
    let right = rect.0 + rect.2;
    let bottom = rect.1 + rect.3;
    let left = clip_edge(subject, |p| p.0 >= rect.0, |a, b| intersect_x(a, b, rect.0));
    let right_edge = clip_edge(&left, |p| p.0 <= right, |a, b| intersect_x(a, b, right));
    let top = clip_edge(&right_edge, |p| p.1 >= rect.1, |a, b| intersect_y(a, b, rect.1));
    clip_edge(&top, |p| p.1 <= bottom, |a, b| intersect_y(a, b, bottom))
}

fn valid_rect(rect: (f64, f64, f64, f64)) -> bool {
    rect.0.is_finite()
        && rect.1.is_finite()
        && rect.2.is_finite()
        && rect.3.is_finite()
        && rect.2 > 0.
        && rect.3 > 0.
        && (rect.0 + rect.2).is_finite()
        && (rect.1 + rect.3).is_finite()
}

/// Source pixels that land inside `viewport` after `degrees` around `center`
/// are exactly `source ∩ inverse(viewport)`. A screenshot crop supplies the
/// rotation only when it contains that whole set.
pub fn screenshot_rotation_supplies(
    source: (f64, f64, f64, f64),
    crop: (f64, f64, f64, f64),
    center: (f64, f64),
    degrees: f64,
    viewport: (f64, f64, f64, f64),
) -> bool {
    if !valid_rect(source) || !valid_rect(crop) || !valid_rect(viewport) {
        return false;
    }
    let Some(preimage) = rotate_quad(rect_corners(viewport), center, -degrees) else {
        return false;
    };
    let needed = clip_rect(&preimage, source);
    if needed.is_empty() {
        return true;
    }
    needed.iter().all(|point| rect_contains(crop, *point, 1e-6))
}

type Quad = [(f64, f64); 4];

fn rect_corners(rect: (f64, f64, f64, f64)) -> Quad {
    [
        (rect.0, rect.1),
        (rect.0 + rect.2, rect.1),
        (rect.0 + rect.2, rect.1 + rect.3),
        (rect.0, rect.1 + rect.3),
    ]
}

fn rotate_quad(corners: Quad, center: (f64, f64), degrees: f64) -> Option<Quad> {
    if !center.0.is_finite()
        || !center.1.is_finite()
        || !degrees.is_finite()
        || corners.iter().any(|(x, y)| !x.is_finite() || !y.is_finite())
    {
        return None;
    }
    let basis = degrees.to_radians().sin_cos();
    let rotated = corners.map(|point| rotate_with_basis(point, center, basis));
    rotated
        .iter()
        .all(|(x, y)| x.is_finite() && y.is_finite())
        .then_some(rotated)
}

fn edges_cross(a: (f64, f64), b: (f64, f64), c: (f64, f64), d: (f64, f64)) -> bool {
    let cross = |p: (f64, f64), q: (f64, f64), r: (f64, f64)| (q.0 - p.0) * (r.1 - p.1) - (q.1 - p.1) * (r.0 - p.0);
    let ab_c = cross(a, b, c);
    let ab_d = cross(a, b, d);
    let cd_a = cross(c, d, a);
    let cd_b = cross(c, d, b);
    ab_c * ab_d < 0. && cd_a * cd_b < 0.
}

fn quad_hits_rect(quad: &Quad, other: (f64, f64, f64, f64), other_corners: &Quad) -> bool {
    if quad.iter().any(|point| rect_contains(other, *point, 0.)) || other_corners.iter().any(|point| {
        // Point in the rotated quad by the same winding as the source rectangle.
        let mut winding = 0i32;
        for index in 0..4 {
            let a = quad[index];
            let b = quad[(index + 1) % 4];
            if a.1 <= point.1 && b.1 > point.1 && (b.0 - a.0) * (point.1 - a.1) - (b.1 - a.1) * (point.0 - a.0) > 0. {
                winding += 1;
            } else if a.1 > point.1 && b.1 <= point.1 && (b.0 - a.0) * (point.1 - a.1) - (b.1 - a.1) * (point.0 - a.0) < 0. {
                winding -= 1;
            }
        }
        winding != 0
    }) {
        return true;
    }
    for index in 0..4 {
        let a = quad[index];
        let b = quad[(index + 1) % 4];
        for other_index in 0..4 {
            let c = other_corners[other_index];
            let d = other_corners[(other_index + 1) % 4];
            if edges_cross(a, b, c, d) {
                return true;
            }
        }
    }
    false
}

/// A framebuffer crop may follow the pointer only when the paint is fully
/// opaque and the crop contains every source pixel that lands in the viewport.
/// Encoded alpha and a viewport slice both fail this.
pub fn rotation_screenshot_admitted(
    color: &str,
    opacity: f64,
    source: (f64, f64, f64, f64),
    crop: (f64, f64, f64, f64),
    center: (f64, f64),
    degrees: f64,
    viewport: (f64, f64, f64, f64),
) -> bool {
    color_fully_opaque(color, opacity) && screenshot_rotation_supplies(source, crop, center, degrees, viewport)
}

/// Draw the object's own paint. `image` means the pixels are the image
/// resource, not `color`. This is not permission to lift a framebuffer crop.
pub fn rotation_source_preview_allowed(
    color: &str,
    opacity: f64,
    image: bool,
    backdrop: bool,
    effects: bool,
    strokes: bool,
    source: (f64, f64, f64, f64),
    center: (f64, f64),
    degrees: f64,
    others: &[(f64, f64, f64, f64)],
) -> bool {
    rotation_source_preview_allowed_iter(
        color, opacity, image, backdrop, effects, strokes, source, center, degrees,
        others.iter().copied(),
    )
}

/// Accept streamed XYWH rectangles so the WASM adapter can borrow its packed input.
pub fn rotation_source_preview_allowed_iter(
    color: &str,
    opacity: f64,
    image: bool,
    backdrop: bool,
    effects: bool,
    strokes: bool,
    source: (f64, f64, f64, f64),
    center: (f64, f64),
    degrees: f64,
    others: impl Iterator<Item = (f64, f64, f64, f64)>,
) -> bool {
    let paint_opaque = if image {
        opacity.is_finite() && opacity >= 1. - 1e-9 && opacity <= 1. + 1e-9
    } else {
        color_fully_opaque(color, opacity)
    };
    if backdrop || effects || strokes || !paint_opaque {
        return false;
    }
    if !valid_rect(source) {
        return false;
    }
    let mut obstacles = others.filter(|other| other.2 > 0. && other.3 > 0.).peekable();
    if obstacles.peek().is_none() {
        return true;
    }
    let corners = rect_corners(source);
    // Preserve the original center-relative arithmetic even at zero degrees.
    let Some(original) = rotate_quad(corners, center, 0.) else { return false };
    let Some(turned) = rotate_quad(corners, center, degrees) else { return false };
    !obstacles.any(|other| {
        if !valid_rect(other) {
            return true;
        }
        let other_corners = rect_corners(other);
        quad_hits_rect(&original, other, &other_corners)
            || quad_hits_rect(&turned, other, &other_corners)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn invalid_rotation_blocks_only_when_a_neighbor_has_positive_area() {
        let source = (0., 0., 40., 20.);
        let far = (100., 100., 3., 3.);
        let allowed = |source, center, degrees, others: &[(f64, f64, f64, f64)]| {
            rotation_source_preview_allowed("#ff0000", 1., false, false, false, false,
                source, center, degrees, others)
        };
        let ignored = [(100., 100., 0., 1.), (0., 0., 1., -1.), (0., 0., f64::NAN, 2.)];
        assert!(allowed(source, (0., 0.), f64::NAN, &[]));
        assert!(allowed(source, (f64::INFINITY, 0.), 10., &ignored));
        assert!(!allowed(source, (0., 0.), f64::NAN, &[far]));
        assert!(!allowed(source, (f64::INFINITY, 0.), 10., &[far]));
        assert!(!allowed((f64::MAX, 0., f64::MAX, 1.), (0., 0.), 10., &[far]));
        assert!(!allowed((0., 0., 0., 1.), (0., 0.), 10., &[]));
    }

    #[test]
    fn zero_degree_footprint_keeps_center_relative_rounding() {
        // At this pivot all four corners round onto (0, 0) even at zero
        // degrees. Substituting the unrotated source box would admit the crop.
        let center = (2_f64.powi(60), 2_f64.powi(60));
        assert!(!rotation_source_preview_allowed("#ffffff", 1., false, false, false, false,
            (8., 8., 4., 4.), center, 0., &[(-1., -1., 2., 2.)]));
    }

    #[test]
    fn original_footprint_cannot_erase_a_neighbor_when_rotation_moves_away() {
        assert!(!rotation_source_preview_allowed(
            "#ff0000", 1., false, false, false, false,
            (0., 0., 100., 10.), (50., 5.), 90., &[(0., 0., 10., 10.)],
        ));
    }

    #[test]
    fn eight_digit_color_stays_translucent_when_opacity_is_one() {
        assert!(!color_fully_opaque("#ff000080", 1.));
        assert!(color_fully_opaque("#ff0000", 1.));
        assert!(color_fully_opaque("#FF0000FF", 1.));
        assert!(!color_fully_opaque("#ff0000", 0.5));
        assert!(!rotation_source_preview_allowed("#ff000080", 1., false, false, false, false, (0., 0., 40., 20.), (20., 10.), 24., &[]));
        let source = (0., 0., 40., 20.);
        let viewport = (0., 0., 80., 40.);
        assert!(!rotation_screenshot_admitted("#ff000080", 1., source, source, (20., 10.), 24., viewport));
    }

    #[test]
    fn viewport_slice_cannot_supply_pixels_that_rotate_into_view() {
        let source = (-100., -100., 300., 300.);
        let viewport = (0., 0., 100., 100.);
        let center = (50., 50.);
        let degrees = 45_f64;
        let visible = (0., 0., 100., 100.);
        // Independent of screenshot_rotation_supplies: invert the same Y-down
        // clockwise rotation with a local matrix.
        let (sin, cos) = (-degrees).to_radians().sin_cos();
        let dx = 3. - center.0;
        let dy = 3. - center.1;
        let preimage = (cos * dx - sin * dy + center.0, sin * dx + cos * dy + center.1);
        assert!(preimage.0 >= source.0 && preimage.0 <= source.0 + source.2);
        assert!(preimage.1 >= source.1 && preimage.1 <= source.1 + source.3);
        assert!(preimage.0 < visible.0 || preimage.0 > visible.0 + visible.2 || preimage.1 < visible.1 || preimage.1 > visible.1 + visible.3);
        assert_eq!(rotate_point(3., 3., center, -degrees), Some(preimage));
        assert!(!screenshot_rotation_supplies(source, visible, center, degrees, viewport));
        assert!(!rotation_screenshot_admitted("#ff0000", 1., source, visible, center, degrees, viewport));
        // The object itself may still be redrawn from its full geometry.
        // That is not a cropped screenshot.
        assert!(rotation_source_preview_allowed("#ff0000", 1., false, false, false, false, source, center, degrees, &[]));
        assert!(rotation_source_preview_allowed("#ffffff", 1., true, false, false, false, source, center, degrees, &[]));
        assert!(!rotation_source_preview_allowed("#ffffff", 0.4, true, false, false, false, source, center, degrees, &[]));
        // A neighbor in front of the rotated footprint blocks the redraw.
        assert!(!rotation_source_preview_allowed("#ff0000", 1., false, false, false, false, source, center, degrees, &[(40., 40., 20., 20.)]));
    }

    #[test]
    fn non_finite_rects_and_out_of_range_opacity_fail_closed() {
        let valid = (0., 0., 40., 20.);
        assert!(!color_fully_opaque("#ff0000", 2.0));
        assert!(!color_fully_opaque("#ff0000", f64::INFINITY));
        assert!(!color_fully_opaque("#ff0000", f64::NAN));
        assert!(!rotation_source_preview_allowed(
            "#ff0000", 2.0, true, false, false, false, valid, (20., 10.), 15., &[],
        ));

        // screenshot_rotation_supplies must reject NaN/inf source, crop, or viewport.
        assert!(!screenshot_rotation_supplies(
            (f64::NAN, 0., f64::NAN, 20.), valid, (20., 10.), 0., valid,
        ));
        assert!(!screenshot_rotation_supplies(
            valid, (0., 0., f64::NAN, 20.), (20., 10.), 0., (500., 500., 20., 20.),
        ));
        assert!(!screenshot_rotation_supplies(
            valid, valid, (20., 10.), 0., (0., 0., f64::NAN, 20.),
        ));

        // rotation_source_preview_allowed must reject NaN source and non-finite positive-area obstacles.
        assert!(!rotation_source_preview_allowed(
            "#ff0000", 1., false, false, false, false,
            (f64::NAN, f64::NAN, f64::NAN, f64::NAN), (0., 0.), 0., &[],
        ));
        assert!(!rotation_source_preview_allowed(
            "#ff0000", 1., false, false, false, false,
            valid, (20., 10.), 10., &[(f64::NAN, 0.0, 10.0, 10.0)],
        ));
        assert!(!rotation_source_preview_allowed(
            "#ff0000", 1., false, false, false, false,
            valid, (20., 10.), 10., &[(0.0, 0.0, f64::INFINITY, 10.0)],
        ));
    }
}
