use super::{
    border_inset_sides, border_outset_sides, enforce_node_layout_invariants, fit_axis, metrics,
    place, resize, Align, Document, GridTrack, GridTrackBase, Layout, Node, SizeMode, Sizing,
};
use std::collections::BTreeMap;

pub(super) fn grid_with_tracks(
    doc: &mut Document,
    id: &str,
    l: &Layout,
) -> Result<(Vec<f64>, Vec<f64>), String> {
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
            let out_of_flow_mask = n.mask && n.mask_type.as_deref() != Some("shape");
            n.visible && !n.sizing_ref().absolute && !out_of_flow_mask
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
    if sizing.width == SizeMode::Hug
        && slots.iter().any(|&(c_idx, _, col, _, span)| {
            nodes[&ids[c_idx]].sizing_ref().width == SizeMode::Fill
                && col_tracks[col..col + span]
                    .iter()
                    .any(|t| t.is_flex())
        })
    {
        sizing.width = SizeMode::Fixed;
    }
    if sizing.height == SizeMode::Hug
        && (l.fill_rows
            || row_tracks.iter().any(|t| t.is_flex())
            || slots.iter().any(|&(c_idx, row, _, span, _)| {
                nodes[&ids[c_idx]].sizing_ref().height == SizeMode::Fill
                    && row_tracks[row..row + span]
                        .iter()
                        .any(|t| !t.is_fixed())
            }))
    {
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
    for &(c_idx, _, col, _, span) in &slots {
        if span > 1 && !col_tracks[col..col + span].iter().any(|t| t.is_flex()) {
            let hug_count = (col..col + span)
                .filter(|&c| col_tracks[c].is_hug())
                .count();
            if hug_count > 0 {
                let current: f64 =
                    col_widths[col..col + span].iter().sum::<f64>() + l.gap * (span - 1) as f64;
                let deficit = (grid_intrinsic_extent(&nodes[&ids[c_idx]], 0, outset(c_idx))
                    - current)
                    .max(0.)
                    / hug_count as f64;
                for c in col..col + span {
                    if col_tracks[c].is_hug() {
                        col_widths[c] = col_tracks[c].clamp_size(col_widths[c] + deficit);
                    }
                }
            }
        }
    }
    if !slots.is_empty() && sizing.width == SizeMode::Hug {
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
        for (c, track) in col_tracks.iter().enumerate() {
            if track.is_flex() {
                col_widths[c] = track.clamp_size(unit_fr * track.flex_weight());
            }
        }
        let total_w =
            col_widths.iter().sum::<f64>() + l.gap * (cols_count - 1) as f64 + pad[1] + pad[3];
        let p = nodes.get_mut(id).unwrap();
        resize(p, total_w, p.height);
    } else {
        let fixed_hug_sum: f64 = col_tracks
            .iter()
            .enumerate()
            .filter(|(_, t)| !t.is_flex())
            .map(|(c, _)| col_widths[c])
            .sum();
        let avail = (nodes[id].width
            - pad[1]
            - pad[3]
            - l.gap * (cols_count - 1) as f64
            - fixed_hug_sum)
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
            heights[row] = row_tracks[row].clamp_size(
                heights[row].max(grid_intrinsic_extent(&nodes[&ids[c_idx]], 1, outset(c_idx))),
            );
        }
    }
    for &(c_idx, row, _, span, _) in &slots {
        if span > 1 && !row_tracks[row..row + span].iter().any(|t| t.is_flex()) {
            let hug_count = (row..row + span)
                .filter(|&r| row_tracks[r].is_hug())
                .count();
            if hug_count > 0 {
                let current: f64 =
                    heights[row..row + span].iter().sum::<f64>() + l.line_gap * (span - 1) as f64;
                let deficit = (grid_intrinsic_extent(&nodes[&ids[c_idx]], 1, outset(c_idx))
                    - current)
                    .max(0.)
                    / hug_count as f64;
                for r in row..row + span {
                    if row_tracks[r].is_hug() {
                        heights[r] = row_tracks[r].clamp_size(heights[r] + deficit);
                    }
                }
            }
        }
    }
    if !slots.is_empty() && sizing.height == SizeMode::Hug {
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
        for (r, track) in row_tracks.iter().enumerate() {
            if track.is_flex() {
                heights[r] = track.clamp_size(unit_fr * track.flex_weight());
            }
        }
        let natural = heights.iter().sum::<f64>()
            + l.line_gap * rows.saturating_sub(1) as f64
            + pad[0]
            + pad[2];
        let p = nodes.get_mut(id).unwrap();
        resize(p, p.width, natural);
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
            pad[3] + column_offsets[col] + col as f64 * l.gap + dx,
            pad[0] + row_offsets[row] + row as f64 * l.line_gap + dy,
            border,
        );
    }
    enforce_node_layout_invariants(nodes, id, &children_before)?;
    Ok((col_widths, heights))
}

/// Distribute available space across flexible (`fr`) tracks while respecting
/// per-track `min` / `max` bounds using exact CSS Grid iterative clamping.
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
            break;
        }
        let unit = remaining.max(0.) / total_fr;
        let mut frozen_any = false;
        let mut next_active = Vec::with_capacity(active.len());
        for &i in &active {
            let track = tracks[i];
            let candidate = unit * track.flex_weight();
            let clamped = track.clamp_size(candidate);
            if (clamped - candidate).abs() > 1e-9 {
                sizes[i] = clamped;
                remaining = (remaining - clamped).max(0.);
                frozen_any = true;
            } else {
                next_active.push(i);
            }
        }
        if !frozen_any {
            for &i in &active {
                sizes[i] = tracks[i].clamp_size(unit * tracks[i].flex_weight());
            }
            break;
        }
        active = next_active;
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
            let out_of_flow_mask = n.mask && n.mask_type.as_deref() != Some("shape");
            n.visible && !n.sizing_value().absolute && !out_of_flow_mask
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
    if sizing.width == SizeMode::Hug
        && slots
            .iter()
            .any(|(id, _, _, _, _)| nodes[id].sizing_value().width == SizeMode::Fill)
    {
        sizing.width = SizeMode::Fixed;
    }
    if sizing.height == SizeMode::Hug
        && (l.fill_rows
            || slots
                .iter()
                .any(|(id, _, _, _, _)| nodes[id].sizing_value().height == SizeMode::Fill))
    {
        sizing.height = SizeMode::Fixed;
    }
    let intrinsic_col = slots
        .iter()
        .map(|(c, _, _, _, span)| {
            ((metrics(&nodes[c], outset(c))[2] - l.gap * (*span - 1) as f64) / *span as f64).max(0.)
        })
        .fold(0., f64::max);
    if !slots.is_empty() && sizing.width == SizeMode::Hug {
        let mut unit_fr = 0.0_f64;
        let p = nodes.get_mut(id).unwrap();
        resize(
            p,
            intrinsic_col * l.columns as f64 + l.gap * (l.columns - 1) as f64 + pad[1] + pad[3],
            p.height,
        )
    }
    let cell = ((nodes[id].width - pad[1] - pad[3] - l.gap * (l.columns - 1) as f64)
        / l.columns as f64)
        .max(0.);
    let rows = slots.iter().map(|(_, r, _, h, _)| r + h).max().unwrap_or(0);
    let mut heights = vec![0f64; rows];
    for (child, row, _, span, cols) in &slots {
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
            )
        }
        let need = (metrics(n, border)[3]
            - l.line_gap * (*span - 1) as f64
            - heights[*row..row + span].iter().sum::<f64>())
        .max(0.)
            / *span as f64;
        for h in &mut heights[*row..row + span] {
            *h += need;
        }
    }
    let natural =
        heights.iter().sum::<f64>() + l.line_gap * rows.saturating_sub(1) as f64 + pad[0] + pad[2];
    if !slots.is_empty() && sizing.height == SizeMode::Hug {
        let p = nodes.get_mut(id).unwrap();
        resize(p, p.width, natural)
    }
    if l.fill_rows && rows > 0 {
        let h = ((nodes[id].height - pad[0] - pad[2] - l.line_gap * (rows - 1) as f64)
            / rows as f64)
            .max(0.);
        heights.fill(h);
    }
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
            pad[3] + col as f64 * (cell + l.gap) + dx,
            pad[0] + row_offsets[row] + row as f64 * l.line_gap + dy,
            border,
        );
    }
    enforce_node_layout_invariants(nodes, id, &children_before)?;
    Ok((vec![cell; l.columns], heights))
}
