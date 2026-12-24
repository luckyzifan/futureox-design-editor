//! Stack Relative sizing solves percentages against the line's remaining
//! space after fixed/fill siblings and gutters, not the full container.

use super::{SizeMode, box_limits, box_metrics, mode, relative_size_with_mode, resize_axis};
use crate::scene::Document;

pub(super) fn fit_relative_line(
    doc: &mut Document,
    ids: &[String],
    axis: usize,
    capacity: f64,
    gap: f64,
    outset: impl Fn(&str) -> [f64; 4],
    sketch_stack: bool,
) {
    // Remaining space is defined once before percentages: authored relative
    // children do not reserve space against each other.
    let mut remaining = capacity - gap * ids.len().saturating_sub(1) as f64;
    for id in ids {
        let node = &doc.nodes[id];
        let s = node.sizing_ref();
        let relative = if axis == 0 {
            s.width == SizeMode::Relative
        } else {
            s.height == SizeMode::Relative
        };
        if relative {
            continue;
        }
        let border = outset(id);
        if mode(&node.sizing_value(), axis) == SizeMode::Fill {
            remaining -= box_limits(node, axis, border, sketch_stack).0;
        } else {
            remaining -= box_metrics(node, border, sketch_stack)[axis + 2];
        }
    }
    let available = remaining.max(0.);
    let mut space = available;
    let mut requested = 0.;
    // (id, local_axis, desired_local_size, projected_extent, min_projected_extent, fixed_part, coeff, local_min, local_max)
    let mut relative = Vec::new();
    // Relative children whose local relative axis projects ~0 onto the container
    // axis must apply their own local size without mutating an orthogonal Fixed axis (#4617).
    let mut uncoupled = Vec::new();
    for id in ids {
        let node = &doc.nodes[id];
        let border = outset(id);
        if let Some((local_axis, mut size, mut extent, coeff)) =
            relative_size_with_mode(node, axis, available, border, sketch_stack)
        {
            if coeff <= 1e-9 {
                // A quarter-turned Relative axis is orthogonal to the line:
                // its authored local dimension keeps referencing the full
                // container capacity instead of a remaining-space share.
                if let Some((_, full_size, full_extent, _)) =
                    relative_size_with_mode(node, axis, capacity, border, sketch_stack)
                {
                    size = full_size;
                    extent = full_extent;
                }
                space -= extent;
                uncoupled.push((id, local_axis, size));
            } else {
                let s = node.sizing_ref();
                let (local_min, local_max) = if local_axis == 0 {
                    (s.min_width, s.max_width)
                } else {
                    (s.min_height, s.max_height)
                };
                let fixed_part = (extent - coeff * size).max(0.);
                let minimum = coeff * local_min + fixed_part;
                relative.push((
                    id, local_axis, size, extent, minimum, fixed_part, coeff, local_min, local_max,
                ));
                requested += extent;
            }
        }
    }
    for (id, local_axis, size) in uncoupled {
        resize_axis(doc.nodes.get_mut(id).unwrap(), local_axis, size);
    }
    if requested <= space || requested == 0. {
        for (id, local_axis, size, _, _, _, _, _, _) in relative {
            resize_axis(doc.nodes.get_mut(id).unwrap(), local_axis, size);
        }
        return;
    }
    // Shrink proportionally if the requested widths and fixed siblings
    // overrun the line. Remove items at their minimum before distributing
    // the remaining space. Resize ONLY the authored relative local axis so
    // rotated children never mutate a Fixed orthogonal axis (#4617).
    let minimum_fraction = |extent: f64, minimum: f64| {
        if extent > 0. { minimum / extent } else { 0. }
    };
    relative.sort_by(|a, b| minimum_fraction(b.3, b.4).total_cmp(&minimum_fraction(a.3, a.4)));
    let mut remaining = relative.as_slice();
    while let Some((&(id, local_axis, size, extent, minimum, _, _, local_min, _), rest)) =
        remaining.split_first()
    {
        if extent * (space.max(0.) / requested.max(f64::MIN_POSITIVE)) >= minimum {
            break;
        }
        let node = doc.nodes.get_mut(id).unwrap();
        if extent > minimum + 1e-9 {
            resize_axis(node, local_axis, local_min);
        } else {
            resize_axis(node, local_axis, size);
        }
        space -= minimum;
        requested -= extent;
        remaining = rest;
    }
    let scale = (space.max(0.) / requested.max(f64::MIN_POSITIVE)).min(1.);
    for &(id, local_axis, size, extent, minimum, fixed_part, coeff, local_min, local_max) in
        remaining
    {
        let n = doc.nodes.get_mut(id).unwrap();
        if scale < 1. && extent > minimum + 1e-9 {
            let target_local = ((extent * scale - fixed_part) / coeff).clamp(local_min, local_max);
            resize_axis(n, local_axis, target_local);
        } else {
            resize_axis(n, local_axis, size);
        }
    }
}
