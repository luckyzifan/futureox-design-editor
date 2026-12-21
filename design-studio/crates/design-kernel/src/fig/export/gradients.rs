use super::Transform;

/// Rotate a gradient coordinate frame by `angle` degrees around the node center.
/// This is the legacy helper used by angular/diamond paints and by arbitrary
/// authored `paint.transform` matrices.
pub(super) fn angle_transform(angle: f64) -> Transform {
    let rad = angle.to_radians();
    let (sin, cos) = rad.sin_cos();
    Transform([
        cos,
        sin,
        -sin,
        cos,
        0.5 - 0.5 * cos + 0.5 * sin,
        0.5 - 0.5 * sin - 0.5 * cos,
    ])
}

/// FIG transform from normalized node coordinates into gradient space for an
/// angle-authored linear gradient. The kernel evaluates the gradient parameter as
/// `((u - 0.5) * cos + (v - 0.5) * sin) / (|cos| + |sin|) + 0.5`, so the
/// exported rotation must be normalized by the projected span `|cos| + |sin|`.
/// Without it a diagonal gradient projects its corners to `-0.2071 .. 1.2071`
/// instead of `0 .. 1`. Axis-aligned angles have span 1 and stay byte-identical.
pub(super) fn linear_angle_transform(angle: f64) -> Transform {
    let rad = angle.to_radians();
    let (sin, cos) = rad.sin_cos();
    let span = (cos.abs() + sin.abs()).max(1e-12);
    // Layout [a, b, c, d, tx, ty]:
    // x' = (cos * u + sin * v) / span + 0.5 - 0.5 * (cos + sin) / span
    // y' = (-sin * u + cos * v) / span + 0.5 - 0.5 * (cos - sin) / span
    Transform([
        cos / span,
        -sin / span,
        sin / span,
        cos / span,
        0.5 - 0.5 * (cos + sin) / span,
        0.5 - 0.5 * (cos - sin) / span,
    ])
}
