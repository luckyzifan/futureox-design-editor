//! Container-axis projection, quarter-turn mapping, and aspect-locked fitting.
use super::{SizeMode, box_metrics, mode, projected_outset_span, resize, resize_axis};
use crate::scene::Node;

#[derive(Clone, Copy)]
pub(super) struct AxisProjection {
    /// Local node axis whose extent changes the projected container extent.
    pub local_axis: usize,
    pub coeff: f64,
    pub other: f64,
    pub outset: f64,
}

/// Project one local extent onto a container stack axis. When rotation turns
/// the orthogonal local dimension into the dominant contributor (45°..135° /
/// 225°..315°, including quarter-turns), fill and limit solving resize that
/// dominant local dimension so near-90° angles never divide by a tiny cosine.
pub(super) fn axis_projection(n: &Node, axis: usize, border: [f64; 4]) -> AxisProjection {
    let [a, b, c, d, _, _] = n.transform.0;
    let outset = projected_outset_span(n, border)[axis];
    let swapped = if axis == 0 {
        c.abs() > a.abs() + 1e-9
    } else {
        b.abs() > d.abs() + 1e-9
    };
    if axis == 0 && !swapped {
        AxisProjection {
            local_axis: 0,
            coeff: a.abs(),
            other: c.abs() * n.height,
            outset,
        }
    } else if axis == 0 {
        AxisProjection {
            local_axis: 1,
            coeff: c.abs(),
            other: a.abs() * n.width,
            outset,
        }
    } else if !swapped {
        AxisProjection {
            local_axis: 1,
            coeff: d.abs(),
            other: b.abs() * n.width,
            outset,
        }
    } else {
        AxisProjection {
            local_axis: 0,
            coeff: b.abs(),
            other: d.abs() * n.height,
            outset,
        }
    }
}

fn locked_aspect_ratio(n: &Node) -> Option<[f64; 2]> {
    if !n.constrain_proportions {
        return None;
    }
    if let Some(ratio @ [x, y]) = n.target_aspect_ratio.as_deref().copied()
        && x.is_finite()
        && y.is_finite()
        && x > 0.
        && y > 0.
    {
        return Some(ratio);
    }
    (n.width.is_finite() && n.height.is_finite() && n.width > 0. && n.height > 0.)
        .then_some([n.width, n.height])
}

/// Effective scale-parameter bounds `(min_t, max_t)` for an aspect-locked
/// child `w = t * rx, h = t * ry` respecting both local min/max constraints.
fn aspect_t_bounds(n: &Node, rx: f64, ry: f64) -> Option<(f64, f64)> {
    let s = n.sizing_ref();
    let lo = (s.min_width / rx).max(s.min_height / ry);
    let hi = (s.max_width / rx).min(s.max_height / ry);
    (lo <= hi + 1e-12).then_some((lo, hi.max(lo)))
}

/// Resize the local axis selected by `axis_projection`. An aspect-locked
/// Auto Layout child derives its other local axis from `targetAspectRatio`
/// unless the perpendicular container axis is itself Fill, and clamps both
/// axes to their min/max bounds.
pub(super) fn resize_axis_fitted(
    n: &mut Node,
    container_axis: usize,
    local_axis: usize,
    size: f64,
) {
    let sizing = n.sizing_ref();
    let other_container_axis = 1 - container_axis;
    let Some([rx, ry]) =
        locked_aspect_ratio(n).filter(|_| mode(&sizing, other_container_axis) != SizeMode::Fill)
    else {
        resize_axis(n, local_axis, size);
        return;
    };
    if let Some((min_t, max_t)) = aspect_t_bounds(n, rx, ry) {
        let t_raw = if local_axis == 0 {
            size / rx
        } else {
            size / ry
        };
        let t = t_raw.clamp(min_t, max_t);
        resize(n, (t * rx).max(0.01), (t * ry).max(0.01));
        return;
    }
    let (min, max) = if local_axis == 0 {
        (sizing.min_width, sizing.max_width)
    } else {
        (sizing.min_height, sizing.max_height)
    };
    let primary = size.clamp(min, max);
    if local_axis == 0 {
        resize(n, primary, (primary * ry / rx).max(0.01));
    } else {
        resize(n, (primary * rx / ry).max(0.01), primary);
    }
}

pub(super) fn fit_axis(n: &mut Node, axis: usize, extent: f64, border: [f64; 4]) {
    let sizing = n.sizing_ref();
    let outset = projected_outset_span(n, border)[axis];
    if let Some([rx, ry]) =
        locked_aspect_ratio(n).filter(|_| mode(&sizing, 1 - axis) != SizeMode::Fill)
    {
        let [a, b, c, d, _, _] = n.transform.0;
        let coeff = if axis == 0 {
            a.abs() * rx + c.abs() * ry
        } else {
            b.abs() * rx + d.abs() * ry
        };
        if coeff > 1e-9 {
            let t_raw = ((extent - outset) / coeff).max(0.);
            if let Some((min_t, max_t)) = aspect_t_bounds(n, rx, ry) {
                let t = t_raw.clamp(min_t, max_t);
                resize(n, (t * rx).max(0.01), (t * ry).max(0.01));
            } else {
                let p = axis_projection(n, axis, border);
                let size = if p.local_axis == 0 {
                    t_raw * rx
                } else {
                    t_raw * ry
                };
                resize_axis_fitted(n, axis, p.local_axis, size.max(0.01));
            }
            return;
        }
    }
    let p = axis_projection(n, axis, border);
    if p.coeff > 1e-9 {
        let size = ((extent - p.other - p.outset) / p.coeff).max(0.01);
        resize_axis_fitted(n, axis, p.local_axis, size);
    }
}

/// Jointly solve a rotated child whose both container axes are Fill/Stretch so
/// 45°..89° non-orthogonal rotations converge in one step without oscillation.
pub(super) fn fit_dual_rotated_fill(
    n: &mut Node,
    extent_x: f64,
    extent_y: f64,
    border: [f64; 4],
) -> bool {
    let [a, b, c, d, _, _] = n.transform.0;
    let (aa, ab, ac, ad) = (a.abs(), b.abs(), c.abs(), d.abs());
    if aa <= 1e-6 || ab <= 1e-6 || ac <= 1e-6 || ad <= 1e-6 {
        return false;
    }
    let [ox, oy] = projected_outset_span(n, border);
    let ex = (extent_x - ox).max(0.);
    let ey = (extent_y - oy).max(0.);
    let s = n.sizing_ref();
    let det = aa * ad - ab * ac;
    let (w, h) = if det.abs() > 1e-6 {
        let ws = (ad * ex - ac * ey) / det;
        let hs = (aa * ey - ab * ex) / det;
        if ws >= s.min_width && hs >= s.min_height && ws <= s.max_width && hs <= s.max_height {
            (ws, hs)
        } else {
            // Infeasible exact box for this aspect/angle: maximize fit inside
            // both extents without collapsing either axis below its minimum.
            let scale_x = ex / (aa + ac);
            let scale_y = ey / (ab + ad);
            let side = scale_x.min(scale_y).max(0.01);
            (side, side)
        }
    } else {
        let side = (ex / (aa + ac)).min(ey / (ab + ad)).max(0.01);
        (side, side)
    };
    resize(n, w.max(0.01), h.max(0.01));
    true
}

pub(super) fn box_fit_axis(
    n: &mut Node,
    axis: usize,
    extent: f64,
    border: [f64; 4],
    sketch_stack: bool,
) {
    if sketch_stack {
        let local_border = if axis == 0 {
            border[3] + border[1]
        } else {
            border[0] + border[2]
        };
        resize_axis_fitted(n, axis, axis, (extent - local_border).max(0.01));
    } else {
        fit_axis(n, axis, extent, border);
    }
}

pub(super) fn limits(n: &Node, axis: usize, border: [f64; 4]) -> (f64, f64) {
    let s = n.sizing_ref();
    let outset = projected_outset_span(n, border)[axis];
    if let Some([rx, ry]) =
        locked_aspect_ratio(n).filter(|_| mode(&s, 1 - axis) != SizeMode::Fill)
        && let Some((min_t, max_t)) = aspect_t_bounds(n, rx, ry)
    {
        let [a, b, c, d, _, _] = n.transform.0;
        let coeff = if axis == 0 {
            a.abs() * rx + c.abs() * ry
        } else {
            b.abs() * rx + d.abs() * ry
        };
        if coeff > 1e-9 {
            return (coeff * min_t + outset, coeff * max_t + outset);
        }
    }
    let p = axis_projection(n, axis, border);
    let (min, max) = if p.local_axis == 0 {
        (s.min_width, s.max_width)
    } else {
        (s.min_height, s.max_height)
    };
    (
        p.coeff * min + p.other + p.outset,
        p.coeff * max + p.other + p.outset,
    )
}

pub(super) fn box_limits(
    n: &Node,
    axis: usize,
    border: [f64; 4],
    sketch_stack: bool,
) -> (f64, f64) {
    if sketch_stack {
        let s = n.sizing_ref();
        let local_border = if axis == 0 {
            border[3] + border[1]
        } else {
            border[0] + border[2]
        };
        if let Some([rx, ry]) =
            locked_aspect_ratio(n).filter(|_| mode(&s, 1 - axis) != SizeMode::Fill)
            && let Some((min_t, max_t)) = aspect_t_bounds(n, rx, ry)
        {
            let scale = if axis == 0 { rx } else { ry };
            return (min_t * scale + local_border, max_t * scale + local_border);
        }
        let (min, max) = if axis == 0 {
            (s.min_width, s.max_width)
        } else {
            (s.min_height, s.max_height)
        };
        (min + local_border, max + local_border)
    } else {
        limits(n, axis, border)
    }
}

pub(super) fn box_fill_sizes(
    nodes: &crate::scene::DocumentNodes,
    ids: &[String],
    axis: usize,
    available: f64,
    gap: f64,
    outset: impl Fn(&str) -> [f64; 4],
    sketch_stack: bool,
) -> Vec<f64> {
    let mut active = Vec::new();
    let mut sizes: Vec<_> = ids
        .iter()
        .enumerate()
        .map(|(index, id)| {
            let n = &nodes[id];
            let sizing = n.sizing_ref();
            let border = outset(id);
            if mode(&sizing, axis) == SizeMode::Fill {
                if sketch_stack {
                    let (min, max) = box_limits(n, axis, border, true);
                    let local_border = if axis == 0 {
                        border[3] + border[1]
                    } else {
                        border[0] + border[2]
                    };
                    active.push((index, (min - local_border).max(0.), (max - local_border).max(0.)));
                    local_border
                } else if let Some([rx, ry]) =
                    locked_aspect_ratio(n).filter(|_| mode(&sizing, 1 - axis) != SizeMode::Fill)
                    && let Some((min_t, max_t)) = aspect_t_bounds(n, rx, ry)
                {
                    let [a, b, c, d, _, _] = n.transform.0;
                    let coeff = if axis == 0 {
                        a.abs() * rx + c.abs() * ry
                    } else {
                        b.abs() * rx + d.abs() * ry
                    };
                    let out = projected_outset_span(n, border)[axis];
                    active.push((index, coeff * min_t, coeff * max_t));
                    out
                } else {
                    let p = axis_projection(n, axis, border);
                    let (min, max) = if p.local_axis == 0 {
                        (sizing.min_width, sizing.max_width)
                    } else {
                        (sizing.min_height, sizing.max_height)
                    };
                    active.push((index, p.coeff * min, p.coeff * max));
                    p.other + p.outset
                }
            } else {
                box_metrics(n, border, sketch_stack)[axis + 2]
            }
        })
        .collect();
    let mut remaining =
        available - gap * ids.len().saturating_sub(1) as f64 - sizes.iter().sum::<f64>();
    while !active.is_empty() {
        let share = remaining / active.len() as f64;
        // A minimum constrains a child's share without giving it a head start.
        // If clamping overspends the line, freeze minima; if it underspends,
        // freeze maxima. The other side may become unconstrained on the next pass.
        let violation: f64 = active
            .iter()
            .map(|&(_, min, max)| share.clamp(min, max) - share)
            .sum();
        active.retain(|&(i, min, max)| {
            if violation == 0. || (violation > 0. && share < min) || (violation < 0. && share > max)
            {
                let size = share.clamp(min, max);
                sizes[i] += size;
                remaining -= size;
                false
            } else {
                true
            }
        });
    }
    sizes
}

pub(crate) fn target_aspect_ratio_valid(ratio: Option<[f64; 2]>) -> bool {
    ratio.is_none_or(|[x, y]| x.is_finite() && y.is_finite() && x > 0. && y > 0.)
}

pub(crate) fn requires_native_shape_schema_7(n: &Node) -> bool {
    n.arc.is_some()
        || n.corner_radius != 0.
        || n.constrain_proportions
        || n.target_aspect_ratio.is_some()
}

pub(super) fn line_envelope(extents: impl IntoIterator<Item = f64>, gap: f64) -> (f64, f64) {
    let mut cursor = 0.0_f64;
    let mut min_edge = f64::INFINITY;
    let mut max_edge = f64::NEG_INFINITY;
    for extent in extents {
        min_edge = min_edge.min(cursor);
        max_edge = max_edge.max(cursor + extent);
        cursor += extent + gap;
    }
    if min_edge.is_finite() {
        (min_edge, max_edge)
    } else {
        (0., 0.)
    }
}

pub(super) fn resolve_unclamped_size(
    current: f64,
    unclamped: Option<f64>,
    min: f64,
    max: f64,
    mode: super::Anchor,
    legacy_bits: Option<u8>,
    relative: bool,
) -> f64 {
    if relative
        || legacy_bits.is_some()
        || !matches!(mode, super::Anchor::Stretch | super::Anchor::Scale)
    {
        return current;
    }
    if let Some(u) = unclamped
        && u.is_finite()
        && (current - u.clamp(min, max)).abs() <= 1e-6
    {
        return u;
    }
    current
}

pub(super) fn next_unclamped_size(
    prev_unclamped: f64,
    old: f64,
    new: f64,
    actual: f64,
    mode: super::Anchor,
    legacy_bits: Option<u8>,
    relative: bool,
) -> Option<f64> {
    if relative || legacy_bits.is_some() {
        return None;
    }
    let ideal = match mode {
        super::Anchor::Stretch => prev_unclamped + (new - old),
        super::Anchor::Scale => super::constraint_projection::proportional_map(prev_unclamped, old, new),
        _ => return None,
    };
    (ideal.is_finite() && (actual - ideal).abs() > 1e-6 && (-1e7..=1e7).contains(&ideal))
        .then_some(ideal)
}
