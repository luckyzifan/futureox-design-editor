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

/// Project one local extent onto a container stack axis. A quarter-turn
/// (90°/270°) maps the container horizontal axis to local height and the
/// vertical axis to local width, so fill and limit solving resize the local
/// dimension that actually contributes to that projection.
pub(super) fn axis_projection(n: &Node, axis: usize, border: [f64; 4]) -> AxisProjection {
    let [a, b, c, d, _, _] = n.transform.0;
    let outset = projected_outset_span(n, border)[axis];
    let quarter_turn = if axis == 0 {
        a.abs() <= 1e-9 && c.abs() > 1e-9
    } else {
        d.abs() <= 1e-9 && b.abs() > 1e-9
    };
    if axis == 0 && !quarter_turn {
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
    } else if !quarter_turn {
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
    if let Some(ratio @ [x, y]) = n.target_aspect_ratio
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

/// Resize the local axis selected by `axis_projection`. An aspect-locked
/// Auto Layout child derives its other local axis from `targetAspectRatio`
/// unless that axis is itself Fill and resolved by the solver.
pub(super) fn resize_axis_fitted(n: &mut Node, local_axis: usize, size: f64) {
    let sizing = n.sizing_ref();
    let other_axis = 1 - local_axis;
    let Some([rx, ry]) =
        locked_aspect_ratio(n).filter(|_| mode(&sizing, other_axis) != SizeMode::Fill)
    else {
        resize_axis(n, local_axis, size);
        return;
    };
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
    let p = axis_projection(n, axis, border);
    if p.coeff > 1e-9 {
        let size = ((extent - p.other - p.outset) / p.coeff).max(0.01);
        resize_axis_fitted(n, p.local_axis, size);
    }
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
        resize_axis_fitted(n, axis, (extent - local_border).max(0.01));
    } else {
        fit_axis(n, axis, extent, border);
    }
}

pub(super) fn limits(n: &Node, axis: usize, border: [f64; 4]) -> (f64, f64) {
    let s = n.sizing_ref();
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
        let (min, max, local_border) = if axis == 0 {
            (s.min_width, s.max_width, border[3] + border[1])
        } else {
            (s.min_height, s.max_height, border[0] + border[2])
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
                    let (min, max, local_border) = if axis == 0 {
                        (sizing.min_width, sizing.max_width, border[3] + border[1])
                    } else {
                        (sizing.min_height, sizing.max_height, border[0] + border[2])
                    };
                    active.push((index, min, max));
                    local_border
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
