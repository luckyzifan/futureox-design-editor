use super::{
    Align, Document, GridTrack, GridTrackBase, Layout, Node, SizeMode, Sizing, border_inset_sides,
    border_outset_sides, enforce_node_layout_invariants, fit_axis, is_out_of_flow_child,
    line_envelope, metrics, place, resize,
};
use std::collections::BTreeMap;

/// Compute the placed row count for a Grid frame using the exact 3-pass
/// CSS Grid placement rules (including `columnSpan` wrapping and explicit
/// `rowStart`), clamped to `1..=64` for `.fig` export track generation (#4946).
pub(super) fn placed_row_count(doc: &Document, id: &str) -> usize {
    let Some(frame) = doc.nodes.get(id) else {
        return 1;
    };
    let Some(l) = frame
        .layout
        .as_deref()
        .filter(|l| l.mode == super::Flow::Grid)
    else {
        return 1;
    };
    let cols_count = l.columns.max(1).min(64);
    let mut ids: Vec<&str> = frame
        .children
        .iter()
        .filter(|cid| {
            doc.nodes
                .get(*cid)
                .is_some_and(|n| n.visible && !is_out_of_flow_child(n))
        })
        .map(String::as_str)
        .collect();
    if l.reverses_flow() {
        ids.reverse();
    }
    let mut occupied: Vec<u64> = Vec::new();
    let mut placed = vec![false; ids.len()];
    let mask = |col: usize, span: usize| (u64::MAX >> (64 - span)) << col;
    let is_free = |occupied: &[u64], row: usize, col: usize, rows: usize, span: usize| {
        col + span <= cols_count
            && occupied[row..row + rows]
                .iter()
                .all(|bits| bits & mask(col, span) == 0)
    };
    let mark = |occupied: &mut [u64], row: usize, col: usize, rows: usize, span: usize| {
        for bits in &mut occupied[row..row + rows] {
            *bits |= mask(col, span);
        }
    };
    let mut max_row = l.grid_rows.len().max(1);
    for (idx, cid) in ids.iter().enumerate() {
        let s = doc.nodes[*cid].sizing_ref();
        if let (Some(rs), Some(cs)) = (s.row_start, s.column_start) {
            let span = s.column_span.min(cols_count);
            let rows = s.row_span;
            let row = rs.saturating_sub(1);
            let col = cs.saturating_sub(1).min(cols_count - span);
            if row + rows > 256 {
                continue;
            }
            if row + rows > occupied.len() {
                occupied.resize(row + rows, 0);
            }
            mark(&mut occupied, row, col, rows, span);
            max_row = max_row.max(row + rows);
            placed[idx] = true;
        }
    }
    for (idx, cid) in ids.iter().enumerate() {
        if placed[idx] {
            continue;
        }
        let s = doc.nodes[*cid].sizing_ref();
        if let (Some(rs), None) = (s.row_start, s.column_start) {
            let span = s.column_span.min(cols_count);
            let rows = s.row_span;
            let mut row = rs.saturating_sub(1);
            let mut col = 0usize;
            while row + rows <= 256 {
                if row + rows > occupied.len() {
                    occupied.resize(row + rows, 0);
                }
                if is_free(&occupied, row, col, rows, span) {
                    mark(&mut occupied, row, col, rows, span);
                    max_row = max_row.max(row + rows);
                    placed[idx] = true;
                    break;
                }
                col += 1;
                if col + span > cols_count {
                    col = 0;
                    row += 1;
                }
            }
        }
    }
    let mut cursor = 0usize;
    for (idx, cid) in ids.iter().enumerate() {
        if placed[idx] {
            continue;
        }
        let s = doc.nodes[*cid].sizing_ref();
        let span = s.column_span.min(cols_count);
        let rows = s.row_span;
        if let Some(cs) = s.column_start {
            let col = cs.saturating_sub(1).min(cols_count - span);
            let mut row = cursor / cols_count + usize::from(cursor % cols_count > col);
            while row + rows <= 256 {
                if row + rows > occupied.len() {
                    occupied.resize(row + rows, 0);
                }
                if is_free(&occupied, row, col, rows, span) {
                    mark(&mut occupied, row, col, rows, span);
                    max_row = max_row.max(row + rows);
                    cursor = row * cols_count + col + span;
                    break;
                }
                row += 1;
            }
        } else {
            loop {
                let row = cursor / cols_count;
                let col = cursor % cols_count;
                if row + rows > 256 {
                    break;
                }
                if row + rows > occupied.len() {
                    occupied.resize(row + rows, 0);
                }
                if is_free(&occupied, row, col, rows, span) {
                    mark(&mut occupied, row, col, rows, span);
                    max_row = max_row.max(row + rows);
                    cursor += span;
                    break;
                }
                cursor += 1;
            }
        }
    }
    // Also honor any explicit row_start on hidden/other children for anchor retention.
    for cid in &frame.children {
        if let Some(n) = doc.nodes.get(cid) {
            let s = n.sizing_ref();
            if let Some(rs) = s.row_start {
                max_row = max_row.max(rs.saturating_sub(1) + s.row_span);
            }
        }
    }
    max_row.clamp(1, 64)
}

pub(super) fn grid_with_tracks(
    doc: &mut Document,
    id: &str,
    l: &Layout,
) -> Result<(Vec<f64>, Vec<f64>), String> {
    let flow_ids: Vec<String> = doc.nodes[id]
        .children
        .iter()
        .filter(|cid| {
            let n = &doc.nodes[*cid];
            n.visible && !is_out_of_flow_child(n)
        })
        .cloned()
        .collect();
    super::group_bounds::refit_flow_groups(doc, &flow_ids);
    grid_node_tracks(&mut doc.nodes, id, l)
}
pub(super) fn grid_node_tracks(
    nodes: &mut crate::scene::DocumentNodes,
    id: &str,
    l: &Layout,
) -> Result<(Vec<f64>, Vec<f64>), String> {
    if !l.has_grid_tracks()
        && nodes[id].children.iter().all(|child| {
            !nodes[child]
                .sizing
                .as_ref()
                .is_some_and(Sizing::has_grid_placement)
        })
    {
        return uniform_grid_tracks(nodes, id, l);
    }
    let children_before = nodes[id].children.clone();
    let cols_count = l.columns.max(1);
    let ids: Vec<_> = nodes[id]
        .children
        .iter()
        .filter(|id| {
            let n = &nodes[*id];
            n.visible && !is_out_of_flow_child(n)
        })
        .cloned()
        .collect();
    let mut ids = ids;
    if l.reverses_flow() {
        ids.reverse();
    }
    let mut placed: Vec<Option<(usize, usize, usize, usize, usize)>> = vec![None; ids.len()];
    let mut occupied: Vec<u64> = Vec::new();
    let mut work = 0usize;
    let ensure_rows = |occupied: &mut Vec<u64>, end: usize| -> Result<(), String> {
        if end > 4096 {
            return Err("Grid row budget exceeded".into());
        }
        if end > occupied.len() {
            occupied.resize(end, 0);
        }
        Ok(())
    };
    // Admission limits each row to 64 columns. Right shift avoids 1 << 64
    // for a full-row span.
    let mask = |col: usize, span: usize| (u64::MAX >> (64 - span)) << col;
    let is_free = |occupied: &[u64], row: usize, col: usize, rows: usize, span: usize| {
        col + span <= cols_count
            && occupied[row..row + rows]
                .iter()
                .all(|bits| bits & mask(col, span) == 0)
    };
    let mark_occupied = |occupied: &mut [u64], row: usize, col: usize, rows: usize, span: usize| {
        for bits in &mut occupied[row..row + rows] {
            *bits |= mask(col, span);
        }
    };

    // Pass 1: items with both explicit row_start and column_start (1-based).
    for (idx, child) in ids.iter().enumerate() {
        let s = nodes[child].sizing_ref();
        if let (Some(rs), Some(cs)) = (s.row_start, s.column_start) {
            let span = s.column_span.min(cols_count);
            let rows = s.row_span;
            let row = rs.saturating_sub(1);
            let col = cs.saturating_sub(1).min(cols_count - span);
            ensure_rows(&mut occupied, row + rows)?;
            mark_occupied(&mut occupied, row, col, rows, span);
            placed[idx] = Some((idx, row, col, rows, span));
        }
    }

    // Pass 2: items with explicit row_start only (CSS Grid locked-row placement).
    for (idx, child) in ids.iter().enumerate() {
        if placed[idx].is_some() {
            continue;
        }
        let s = nodes[child].sizing_ref();
        if let (Some(rs), None) = (s.row_start, s.column_start) {
            let span = s.column_span.min(cols_count);
            let rows = s.row_span;
            let mut row = rs.saturating_sub(1);
            let mut col = 0usize;
            loop {
                work += 1;
                if work > 1_000_000 {
                    return Err("Grid placement budget exceeded".into());
                }
                ensure_rows(&mut occupied, row + rows)?;
                if is_free(&occupied, row, col, rows, span) {
                    mark_occupied(&mut occupied, row, col, rows, span);
                    placed[idx] = Some((idx, row, col, rows, span));
                    break;
                }
                col += 1;
                if col + span > cols_count {
                    col = 0;
                    row += 1;
                }
            }
        }
    }

    // Pass 3: remaining auto-flow items (including explicit column_start with auto row).
    let mut cursor = 0usize;
    for (idx, child) in ids.iter().enumerate() {
        if placed[idx].is_some() {
            continue;
        }
        let s = nodes[child].sizing_ref();
        let span = s.column_span.min(cols_count);
        let rows = s.row_span;
        if let Some(cs) = s.column_start {
            let col = cs.saturating_sub(1).min(cols_count - span);
            let mut row = cursor / cols_count + usize::from(cursor % cols_count > col);
            loop {
                work += 1;
                if work > 1_000_000 {
                    return Err("Grid placement budget exceeded".into());
                }
                ensure_rows(&mut occupied, row + rows)?;
                if is_free(&occupied, row, col, rows, span) {
                    mark_occupied(&mut occupied, row, col, rows, span);
                    placed[idx] = Some((idx, row, col, rows, span));
                    cursor = row * cols_count + col + span;
                    break;
                }
                row += 1;
            }
        } else {
            loop {
                work += 1;
                if work > 1_000_000 {
                    return Err("Grid placement budget exceeded".into());
                }
                let row = cursor / cols_count;
                let col = cursor % cols_count;
                ensure_rows(&mut occupied, row + rows)?;
                if is_free(&occupied, row, col, rows, span) {
                    mark_occupied(&mut occupied, row, col, rows, span);
                    placed[idx] = Some((idx, row, col, rows, span));
                    cursor += span;
                    break;
                }
                cursor += 1;
            }
        }
    }
    let slots: Vec<_> = placed.into_iter().flatten().collect();

    let col_tracks: Vec<GridTrack> = if l.grid_columns.is_empty() {
        vec![GridTrack::Flex { value: 1.0 }; cols_count]
    } else {
        l.grid_columns.clone()
    };
    let rows = slots
        .iter()
        .map(|(_, r, _, h, _)| r + h)
        .max()
        .unwrap_or(0)
        .max(l.grid_rows.len());
    let row_tracks: Vec<GridTrack> = (0..rows)
        .map(|r| {
            l.grid_rows.get(r).copied().unwrap_or(if l.fill_rows {
                GridTrack::Flex { value: 1.0 }
            } else {
                GridTrack::Hug
            })
        })
        .collect();

    let inset = if l.borders_affect_layout {
        border_inset_sides(&nodes[id])
    } else {
        [0.; 4]
    };
    let pad = [
        l.padding[0] + inset[0],
        l.padding[1] + inset[1],
        l.padding[2] + inset[2],
        l.padding[3] + inset[3],
    ];
    let borders: Vec<[f64; 4]> = if l.borders_affect_layout {
        ids.iter()
            .map(|child| border_outset_sides(&nodes[child]))
            .collect()
    } else {
        Vec::new()
    };
    let outset = |idx: usize| borders.get(idx).copied().unwrap_or([0.; 4]);

    let mut sizing = nodes[id].sizing_value();
    // Resolve hug/fill dependencies locally for this pass without mutating
    // the node's authored Hug sizing mode.
    let hug_fill_width = sizing.width == SizeMode::Hug
        && slots.iter().any(|&(c_idx, _, col, _, span)| {
            nodes[&ids[c_idx]].sizing_ref().width == SizeMode::Fill
                && col_tracks[col..col + span].iter().any(|t| t.is_flex())
        });
    if hug_fill_width {
        sizing.width = SizeMode::Fixed;
    }
    let hug_fill_height = sizing.height == SizeMode::Hug
        && slots.iter().any(|&(c_idx, row, _, span, _)| {
            nodes[&ids[c_idx]].sizing_ref().height == SizeMode::Fill
                && row_tracks[row..row + span].iter().any(|t| !t.is_fixed())
        });
    if hug_fill_height {
        sizing.height = SizeMode::Fixed;
    }

    // Resolve column widths (Fixed -> Hug -> Flex with min/max water-filling).
    let mut col_widths: Vec<f64> = col_tracks
        .iter()
        .map(|t| match t.base() {
            GridTrackBase::Fixed(value) => t.clamp_size(value),
            GridTrackBase::Hug => t.min_bound().unwrap_or(0.),
            GridTrackBase::Flex(_) => 0.,
        })
        .collect();
    for &(c_idx, _, col, _, span) in &slots {
        if span == 1 && col_tracks[col].is_hug() {
            col_widths[col] = col_tracks[col].clamp_size(
                col_widths[col].max(grid_intrinsic_extent(&nodes[&ids[c_idx]], 0, outset(c_idx))),
            );
        }
    }
    distribute_hug_span_deficits(
        &col_tracks,
        &mut col_widths,
        l.gap,
        slots.iter().filter(|&&(_, _, _, _, span)| span > 1).map(
            |&(c_idx, _, col, _, span)| {
                (col, span, grid_intrinsic_extent(&nodes[&ids[c_idx]], 0, outset(c_idx)))
            },
        ),
    );
    let hug_width = if !slots.is_empty()
        && (sizing.width == SizeMode::Hug || hug_fill_width)
    {
        let mut unit_fr = 0.0_f64;
        for &(c_idx, _, col, _, span) in &slots {
            let fr_sum: f64 = col_tracks[col..col + span]
                .iter()
                .map(|t| t.flex_weight())
                .sum();
            if fr_sum > 0. {
                let non_fr: f64 = (col..col + span)
                    .filter(|&c| !col_tracks[c].is_flex())
                    .map(|c| col_widths[c])
                    .sum();
                let need = ((grid_intrinsic_extent(&nodes[&ids[c_idx]], 0, outset(c_idx))
                    - l.gap * (span - 1) as f64
                    - non_fr)
                    / fr_sum)
                    .max(0.);
                unit_fr = unit_fr.max(need);
            }
        }
        let mut natural = col_widths.clone();
        for (c, track) in col_tracks.iter().enumerate() {
            if track.is_flex() {
                natural[c] = track.clamp_size(unit_fr * track.flex_weight());
            }
        }
        let (min_e, max_e) = line_envelope(natural.iter().copied(), l.gap);
        let total_w = (max_e - min_e) + pad[1] + pad[3];
        let current = nodes[id].width;
        (sizing.width == SizeMode::Hug
            || total_w > current + 1e-9 * current.abs().max(1.))
            .then_some((natural, total_w))
    } else {
        None
    };
    if let Some((natural, total_w)) = hug_width {
        col_widths = natural;
        let p = nodes.get_mut(id).unwrap();
        resize(p, total_w, p.height);
    } else {
        let fixed_hug_sum: f64 = col_tracks
            .iter()
            .enumerate()
            .filter(|(_, t)| !t.is_flex())
            .map(|(c, _)| col_widths[c])
            .sum();
        let avail =
            (nodes[id].width - pad[1] - pad[3] - l.gap * (cols_count - 1) as f64 - fixed_hug_sum)
                .max(0.);
        distribute_flex_tracks(&col_tracks, &mut col_widths, avail);
    }

    // Resolve row heights (fit horizontal children first so wrapping text measures at column width).
    for &(c_idx, _, col, _, cols) in &slots {
        let w = col_widths[col..col + cols].iter().sum::<f64>() + l.gap * (cols - 1) as f64;
        let border = outset(c_idx);
        let n = nodes.get_mut(&ids[c_idx]).unwrap();
        let s = n.sizing_ref();
        let stretch_x = match s.justify_self {
            Some(j) => s.width == SizeMode::Fill || j == Align::Stretch,
            None => {
                s.width == SizeMode::Fill
                    || l.justify == Align::Stretch
                    || s.align_self.unwrap_or(l.align) == Align::Stretch
            }
        };
        if stretch_x {
            fit_axis(n, 0, w, border);
        }
    }
    let mut heights: Vec<f64> = row_tracks
        .iter()
        .map(|t| match t.base() {
            GridTrackBase::Fixed(value) => t.clamp_size(value),
            GridTrackBase::Hug => t.min_bound().unwrap_or(0.),
            GridTrackBase::Flex(_) => 0.,
        })
        .collect();
    for &(c_idx, row, _, span, _) in &slots {
        if span == 1 && row_tracks[row].is_hug() {
            heights[row] = row_tracks[row].clamp_size(heights[row].max(grid_intrinsic_extent(
                &nodes[&ids[c_idx]],
                1,
                outset(c_idx),
            )));
        }
    }
    distribute_hug_span_deficits(
        &row_tracks,
        &mut heights,
        l.line_gap,
        slots.iter().filter(|&&(_, _, _, span, _)| span > 1).map(
            |&(c_idx, row, _, span, _)| {
                (row, span, grid_intrinsic_extent(&nodes[&ids[c_idx]], 1, outset(c_idx)))
            },
        ),
    );
    let hug_height = if !slots.is_empty()
        && (sizing.height == SizeMode::Hug || hug_fill_height)
    {
        let mut unit_fr = 0.0_f64;
        for &(c_idx, row, _, span, _) in &slots {
            let fr_sum: f64 = row_tracks[row..row + span]
                .iter()
                .map(|t| t.flex_weight())
                .sum();
            if fr_sum > 0. {
                let non_fr: f64 = (row..row + span)
                    .filter(|&r| !row_tracks[r].is_flex())
                    .map(|r| heights[r])
                    .sum();
                let need = ((grid_intrinsic_extent(&nodes[&ids[c_idx]], 1, outset(c_idx))
                    - l.line_gap * (span - 1) as f64
                    - non_fr)
                    / fr_sum)
                    .max(0.);
                unit_fr = unit_fr.max(need);
            }
        }
        let mut natural = heights.clone();
        for (r, track) in row_tracks.iter().enumerate() {
            if track.is_flex() {
                natural[r] = track.clamp_size(unit_fr * track.flex_weight());
            }
        }
        let (min_e, max_e) = line_envelope(natural.iter().copied(), l.line_gap);
        let total_h = (max_e - min_e) + pad[0] + pad[2];
        let current = nodes[id].height;
        (sizing.height == SizeMode::Hug
            || total_h > current + 1e-9 * current.abs().max(1.))
            .then_some((natural, total_h))
    } else {
        None
    };
    if let Some((natural, total_h)) = hug_height {
        heights = natural;
        let p = nodes.get_mut(id).unwrap();
        resize(p, p.width, total_h);
    } else if rows > 0 {
        let non_flex_h: f64 = (0..rows)
            .filter(|&r| !row_tracks[r].is_flex())
            .map(|r| heights[r])
            .sum();
        let avail_h =
            (nodes[id].height - pad[0] - pad[2] - l.line_gap * (rows - 1) as f64 - non_flex_h)
                .max(0.);
        distribute_flex_tracks(&row_tracks, &mut heights, avail_h);
    }

    let col_min_edge = line_envelope(col_widths.iter().copied(), l.gap).0;
    let row_min_edge = line_envelope(heights.iter().copied(), l.line_gap).0;
    let column_offsets = track_offsets(&col_widths);
    let row_offsets = track_offsets(&heights);
    for (c_idx, row, col, span, cols) in slots {
        let w = col_widths[col..col + cols].iter().sum::<f64>() + l.gap * (cols - 1) as f64;
        let h = heights[row..row + span].iter().sum::<f64>() + l.line_gap * (span - 1) as f64;
        let border = outset(c_idx);
        let n = nodes.get_mut(&ids[c_idx]).unwrap();
        let s = n.sizing_ref();
        let justify = s.justify_self.unwrap_or(l.justify);
        let align = s.align_self.unwrap_or(l.align);
        if s.height == SizeMode::Fill || align == Align::Stretch {
            fit_axis(n, 1, h, border);
        }
        let m = metrics(n, border);
        // Grid's inline axis follows `justifySelf`/`justify`; `alignSelf`/`align`
        // positions the block axis independently.
        let dx = justify.offset(w - m[2]);
        let dy = align.offset(h - m[3]);
        place(
            n,
            pad[3] + column_offsets[col] + col as f64 * l.gap - col_min_edge + dx,
            pad[0] + row_offsets[row] + row as f64 * l.line_gap - row_min_edge + dy,
            border,
        );
    }
    enforce_node_layout_invariants(nodes, id, &children_before)?;
    Ok((col_widths, heights))
}

/// Resolve intrinsic contributions in increasing span order; each group
/// plans its track growth against the same base sizes. This preserves explicit
/// grid positions when only paint order changes (#5920).
/// See CSS Grid 2 §12.5, https://www.w3.org/TR/css-grid-2/#algo-content
fn distribute_hug_span_deficits(
    tracks: &[GridTrack],
    sizes: &mut [f64],
    gap: f64,
    contributions: impl Iterator<Item = (usize, usize, f64)>,
) {
    let mut groups = BTreeMap::<usize, Vec<(usize, f64)>>::new();
    for (start, span, required) in contributions {
        if !tracks[start..start + span].iter().any(|t| t.is_flex()) {
            groups.entry(span).or_default().push((start, required));
        }
    }
    let mut planned = Vec::<f64>::new();
    let mut scratch = Vec::<f64>::new();
    for (span, group) in groups {
        if group.len() == 1 {
            let (start, required) = group[0];
            distribute_hug_span_deficit(tracks, sizes, start, span, gap, required);
            continue;
        }
        planned.clear();
        planned.extend_from_slice(sizes);
        for (start, required) in group {
            let end = start + span;
            scratch.clear();
            scratch.extend_from_slice(&sizes[start..end]);
            distribute_hug_span_deficit(&tracks[start..end], &mut scratch, 0, span, gap, required);
            for (size, estimate) in planned[start..end].iter_mut().zip(&scratch) {
                *size = size.max(*estimate);
            }
        }
        sizes.copy_from_slice(&planned);
    }
}

/// Iteratively distribute a spanning item's deficit across `Hug` tracks,
/// redistributing leftovers when any track hits its `max` bound (#4940).
fn distribute_hug_span_deficit(
    tracks: &[GridTrack],
    sizes: &mut [f64],
    start: usize,
    span: usize,
    gap: f64,
    required: f64,
) {
    let current: f64 = sizes[start..start + span].iter().sum::<f64>() + gap * (span - 1) as f64;
    let mut deficit = (required - current).max(0.);
    if deficit <= 1e-9 {
        return;
    }
    let mut active: Vec<usize> = (start..start + span)
        .filter(|&i| tracks[i].is_hug())
        .collect();
    while !active.is_empty() && deficit > 1e-9 {
        let share = deficit / active.len() as f64;
        let mut clamped_any = false;
        let mut next = Vec::with_capacity(active.len());
        for &i in &active {
            let candidate = sizes[i] + share;
            let clamped = tracks[i].clamp_size(candidate);
            if clamped < candidate - 1e-9 {
                let gained = (clamped - sizes[i]).max(0.);
                sizes[i] = clamped;
                deficit = (deficit - gained).max(0.);
                clamped_any = true;
            } else {
                next.push(i);
            }
        }
        if !clamped_any {
            for &i in &active {
                sizes[i] = tracks[i].clamp_size(sizes[i] + share);
            }
            break;
        }
        active = next;
    }
}

/// Distribute available space across flexible (`fr`) tracks while respecting
/// per-track `min` / `max` bounds using signed-violation single-side freezing
/// matching Flexbox `box_fill_sizes` (#4940, #4946).
fn distribute_flex_tracks(tracks: &[GridTrack], sizes: &mut [f64], available: f64) {
    let mut active: Vec<usize> = tracks
        .iter()
        .enumerate()
        .filter(|(_, t)| t.is_flex())
        .map(|(i, _)| i)
        .collect();
    if active.is_empty() {
        return;
    }
    let mut remaining = available.max(0.);
    while !active.is_empty() {
        let total_fr: f64 = active.iter().map(|&i| tracks[i].flex_weight()).sum();
        if total_fr <= 0. {
            for &i in &active {
                sizes[i] = tracks[i].clamp_size(0.);
            }
            break;
        }
        let unit = remaining.max(0.) / total_fr;
        let violation: f64 = active
            .iter()
            .map(|&i| {
                let candidate = unit * tracks[i].flex_weight();
                tracks[i].clamp_size(candidate) - candidate
            })
            .sum();
        let mut frozen_any = false;
        active.retain(|&i| {
            let track = tracks[i];
            let candidate = unit * track.flex_weight();
            let clamped = track.clamp_size(candidate);
            let diff = clamped - candidate;
            let freeze = if violation.abs() <= 1e-9 {
                diff.abs() > 1e-9
            } else if violation > 0. {
                diff > 1e-9
            } else {
                diff < -1e-9
            };
            if freeze {
                sizes[i] = clamped;
                remaining -= clamped;
                frozen_any = true;
                false
            } else {
                true
            }
        });
        if !frozen_any {
            for &i in &active {
                let candidate = unit * tracks[i].flex_weight();
                sizes[i] = tracks[i].clamp_size(candidate);
            }
            break;
        }
    }
}
// A fill dimension is a result of track placement. Feeding the previous
// resolved size back into hug measurement makes spanning tracks ratchet.
fn grid_intrinsic_extent(node: &Node, axis: usize, border: [f64; 4]) -> f64 {
    let sizing = node.sizing_ref();
    let w = if sizing.width == SizeMode::Fill {
        sizing.min_width
    } else {
        node.width
    };
    let h = if sizing.height == SizeMode::Fill {
        sizing.min_height
    } else {
        node.height
    };
    let [a, b, c, d, _, _] = node.transform.0;
    let bh = border[3] + border[1];
    let bv = border[0] + border[2];
    if axis == 0 {
        a.abs() * (w + bh) + c.abs() * (h + bv)
    } else {
        b.abs() * (w + bh) + d.abs() * (h + bv)
    }
}

fn track_offsets(sizes: &[f64]) -> Vec<f64> {
    let mut offset = -0.0;
    sizes
        .iter()
        .map(|&size| {
            let start = offset;
            offset += size;
            start
        })
        .collect()
}

fn uniform_grid_tracks(
    nodes: &mut crate::scene::DocumentNodes,
    id: &str,
    l: &Layout,
) -> Result<(Vec<f64>, Vec<f64>), String> {
    let children_before = nodes[id].children.clone();
    let ids: Vec<_> = nodes[id]
        .children
        .iter()
        .filter(|id| {
            let n = &nodes[*id];
            n.visible && !is_out_of_flow_child(n)
        })
        .cloned()
        .collect();
    let mut ids = ids;
    if l.reverses_flow() {
        ids.reverse();
    }
    let mut slots = Vec::new();
    let mut occupied: Vec<u64> = Vec::new();
    let mut cursor = 0;
    let mut work = 0;
    for child in ids {
        let s = nodes[&child].sizing_value();
        let span = s.column_span.min(l.columns);
        let rows = s.row_span;
        loop {
            work += 1;
            if work > 1_000_000 {
                return Err("Grid placement budget exceeded".into());
            }
            let row = cursor / l.columns;
            let col = cursor % l.columns;
            if row + rows > 4096 {
                return Err("Grid row budget exceeded".into());
            }
            if occupied.len() < row + rows {
                occupied.resize(row + rows, 0);
            }
            // The admitted range is 1..=64 columns, including full-row spans.
            if col + span <= l.columns {
                let mask = (u64::MAX >> (64 - span)) << col;
                let band = &mut occupied[row..row + rows];
                if band.iter().all(|line| line & mask == 0) {
                    for line in band {
                        *line |= mask;
                    }
                    slots.push((child, row, col, rows, span));
                    cursor += span;
                    break;
                }
            }
            cursor += 1;
        }
    }
    let inset = if l.borders_affect_layout {
        border_inset_sides(&nodes[id])
    } else {
        [0.; 4]
    };
    let pad = [
        l.padding[0] + inset[0],
        l.padding[1] + inset[1],
        l.padding[2] + inset[2],
        l.padding[3] + inset[3],
    ];
    let borders: BTreeMap<_, [f64; 4]> = if l.borders_affect_layout {
        slots
            .iter()
            .filter_map(|(child, _, _, _, _)| {
                let border = border_outset_sides(&nodes[child]);
                border
                    .iter()
                    .any(|&v| v > 0.)
                    .then(|| (child.clone(), border))
            })
            .collect()
    } else {
        BTreeMap::new()
    };
    let outset = |child: &str| borders.get(child).copied().unwrap_or([0.; 4]);
    let mut sizing = nodes[id].sizing_value();
    // Resolve hug/fill dependencies locally for this pass without mutating
    // the node's authored Hug sizing mode.
    let hug_fill_width = sizing.width == SizeMode::Hug
        && slots
            .iter()
            .any(|(id, _, _, _, _)| nodes[id].sizing_value().width == SizeMode::Fill);
    if hug_fill_width {
        sizing.width = SizeMode::Fixed;
    }
    let hug_fill_height = sizing.height == SizeMode::Hug
        && slots
            .iter()
            .any(|(id, _, _, _, _)| nodes[id].sizing_value().height == SizeMode::Fill);
    if hug_fill_height {
        sizing.height = SizeMode::Fixed;
    }
    let intrinsic_col = slots
        .iter()
        .map(|(c, _, _, _, span)| {
            ((grid_intrinsic_extent(&nodes[c], 0, outset(c)) - l.gap * (*span - 1) as f64)
                / *span as f64)
                .max(0.)
        })
        .fold(0., f64::max);
    let intrinsic_width = if slots.is_empty() {
        0.
    } else {
        let (min_e, max_e) =
            line_envelope(std::iter::repeat_n(intrinsic_col, l.columns), l.gap);
        (max_e - min_e) + pad[1] + pad[3]
    };
    let current_width = nodes[id].width;
    let hug_width_active = !slots.is_empty()
        && (sizing.width == SizeMode::Hug
            || (hug_fill_width
                && intrinsic_width > current_width + 1e-9 * current_width.abs().max(1.)));
    if hug_width_active {
        let p = nodes.get_mut(id).unwrap();
        resize(p, intrinsic_width, p.height);
    }
    let cell = if hug_width_active {
        intrinsic_col
    } else {
        ((nodes[id].width - pad[1] - pad[3] - l.gap * (l.columns - 1) as f64) / l.columns as f64)
            .max(0.)
    };
    let rows = slots.iter().map(|(_, r, _, h, _)| r + h).max().unwrap_or(0);
    let mut heights = vec![0f64; rows];
    for (child, _, _, _, cols) in &slots {
        let border = outset(child);
        let n = nodes.get_mut(child).unwrap();
        let s = n.sizing_value();
        let stretch_x = match s.justify_self {
            Some(j) => s.width == SizeMode::Fill || j == Align::Stretch,
            None => {
                s.width == SizeMode::Fill
                    || l.justify == Align::Stretch
                    || s.align_self.unwrap_or(l.align) == Align::Stretch
            }
        };
        if stretch_x {
            fit_axis(
                n,
                0,
                cell * *cols as f64 + l.gap * (*cols - 1) as f64,
                border,
            );
        }
    }
    // Two-phase intrinsic row heights (single-row items before spanning items)
    // using `grid_intrinsic_extent` to prevent Fill ratchet inflation (#4940, #4946).
    for (child, row, _, span, _) in &slots {
        if *span == 1 {
            let border = outset(child);
            heights[*row] = heights[*row].max(grid_intrinsic_extent(&nodes[child], 1, border));
        }
    }
    // A spanning item raises every spanned hug row to an equal share of its
    // intrinsic extent minus the interior gaps, so a `rowSpan` child never
    // shifts later rows by distributing the deficit onto already-sized rows
    // (#5813: second-row children moved +5px when a single-row sibling set a
    // smaller floor first). Shares are floors, never additive, so repeated
    // solves stay idempotent and Fill children (intrinsic = min) cannot
    // re-inflate rows (#4940).
    for (child, row, _, span, _) in &slots {
        if *span > 1 {
            let border = outset(child);
            let share = ((grid_intrinsic_extent(&nodes[child], 1, border)
                - l.line_gap * (*span - 1) as f64)
                / *span as f64)
                .max(0.);
            for h in &mut heights[*row..row + span] {
                *h = h.max(share);
            }
        }
    }
    let hug_height = if !slots.is_empty()
        && (sizing.height == SizeMode::Hug || hug_fill_height)
    {
        let mut natural = heights.clone();
        if l.fill_rows && rows > 0 {
            let max_row = natural.iter().copied().fold(0., f64::max);
            natural.fill(max_row);
        }
        let (min_e, max_e) = line_envelope(natural.iter().copied(), l.line_gap);
        let total_h = (max_e - min_e) + pad[0] + pad[2];
        let current = nodes[id].height;
        (sizing.height == SizeMode::Hug
            || total_h > current + 1e-9 * current.abs().max(1.))
            .then_some((natural, total_h))
    } else {
        None
    };
    if let Some((natural, total_h)) = hug_height {
        heights = natural;
        let p = nodes.get_mut(id).unwrap();
        resize(p, p.width, total_h);
    } else if l.fill_rows && rows > 0 {
        let h = ((nodes[id].height - pad[0] - pad[2] - l.line_gap * (rows - 1) as f64)
            / rows as f64)
            .max(0.);
        heights.fill(h);
    }
    let col_min_edge = line_envelope(std::iter::repeat_n(cell, l.columns), l.gap).0;
    let row_min_edge = line_envelope(heights.iter().copied(), l.line_gap).0;
    let mut row_offsets = Vec::with_capacity(rows + 1);
    let mut offset = -0.0;
    row_offsets.push(offset);
    for &height in &heights {
        offset += height;
        row_offsets.push(offset);
    }
    for (child, row, col, span, cols) in slots {
        let w = cell * cols as f64 + l.gap * (cols - 1) as f64;
        let h = heights[row..row + span].iter().sum::<f64>() + l.line_gap * (span - 1) as f64;
        let border = outset(&child);
        let n = nodes.get_mut(&child).unwrap();
        let s = n.sizing_value();
        if s.height == SizeMode::Fill || s.align_self.unwrap_or(l.align) == Align::Stretch {
            fit_axis(n, 1, h, border)
        }
        let m = metrics(n, border);
        let justify = s.justify_self.unwrap_or(l.justify);
        let align = s.align_self.unwrap_or(l.align);
        let dx = justify.offset(w - m[2]);
        let dy = align.offset(h - m[3]);
        place(
            n,
            pad[3] + col as f64 * (cell + l.gap) - col_min_edge + dx,
            pad[0] + row_offsets[row] + row as f64 * l.line_gap - row_min_edge + dy,
            border,
        );
    }
    enforce_node_layout_invariants(nodes, id, &children_before)?;
    Ok((vec![cell; l.columns], heights))
}
