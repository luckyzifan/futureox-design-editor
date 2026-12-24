use super::{Document, Map, Node, Value, json, note_lossy, sketch_canvas_grids};

pub(crate) fn export_sketch_layout_grids(
    doc: &Document,
    id: &str,
    n: &Node,
    layer: &mut Map<String, Value>,
    lossy: &mut Vec<String>,
) {
    if let Some(entry) = sketch_canvas_grids::entry(doc, id) {
        sketch_canvas_grids::write_native(entry, layer);
    }
    let mut all_grids: Vec<&crate::scene::LayoutGrid> = Vec::new();
    if let Some(grid) = &n.layout_grid {
        all_grids.push(grid);
    }
    all_grids.extend(n.layout_grids.iter());
    if all_grids.is_empty() {
        return;
    }
    if !layer.contains_key("grid")
        && let Some(uniform) = all_grids
            .iter()
            .copied()
            .find(|g| g.axis == "uniform" && g.visible)
            .or_else(|| all_grids.iter().copied().find(|g| g.axis == "uniform"))
    {
        let cell = if uniform.count == 0 {
            uniform.section_size.unwrap_or(8.)
        } else {
            uniform
                .section_size
                .unwrap_or_else(|| uniform.tracks(n.width).first().copied().unwrap_or(8.))
        };
        layer.insert(
            "grid".into(),
            json!({"_class": "simpleGrid", "isEnabled": uniform.visible,
                   "gridSize": cell, "thickGridTimes": 1}),
        );
    }
    let col_grid = all_grids
        .iter()
        .copied()
        .find(|g| g.axis == "column" && g.visible)
        .or_else(|| all_grids.iter().copied().find(|g| g.axis == "column"));
    let row_grid = all_grids
        .iter()
        .copied()
        .find(|g| g.axis == "row" && g.visible)
        .or_else(|| all_grids.iter().copied().find(|g| g.axis == "row"));
    if !layer.contains_key("layout") && (col_grid.is_some() || row_grid.is_some()) {
        let primary = col_grid.or(row_grid).unwrap();
        let extent = if col_grid.is_some() {
            n.width
        } else {
            n.height
        };
        let count = if primary.count == 0 {
            primary.spans(extent).len().clamp(1, 64) as u32
        } else {
            primary.count
        };
        let track = primary
            .section_size
            .filter(|_| primary.alignment.as_deref() != Some("stretch"))
            .unwrap_or_else(|| primary.tracks(extent).first().copied().unwrap_or(1.));
        let (draw_vertical, draw_horizontal, is_enabled, gutter_width, gutter_height) =
            match (col_grid, row_grid) {
                (Some(col), Some(row)) => (
                    col.visible,
                    row.visible,
                    col.visible || row.visible,
                    col.gutter,
                    row.gutter,
                ),
                (Some(col), None) => (true, false, col.visible, col.gutter, 20.),
                (None, Some(row)) => (false, true, row.visible, 0., row.gutter),
                (None, None) => unreachable!(),
            };
        layer.insert(
            "layout".into(),
            json!({"_class": "layoutGrid", "isEnabled": is_enabled,
                   "drawVertical": draw_vertical,
                   "drawHorizontal": draw_horizontal,
                   "drawHorizontalLines": false,
                   "numberOfColumns": count,
                   "columnWidth": track,
                   "gutterWidth": gutter_width,
                   "gutterHeight": gutter_height,
                   "guttersOutside": false,
                   "horizontalOffset": primary.margin}),
        );
    }
    note_lossy(lossy, "layout-grid-color-not-in-sketch-document");
}
