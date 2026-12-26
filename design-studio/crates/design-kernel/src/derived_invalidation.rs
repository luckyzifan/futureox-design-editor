//! Proven field-to-derived-product edges. Unknown fields take the full resolve
//! path; a new schema field cannot accidentally enter this allow-list.
use crate::scene::{Node, Stroke};

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum PaintChange {
    Material,
    ZoomFocus,
    Bounds,
}

fn same_stroke_geometry(old: &Stroke, next: &Stroke) -> bool {
    let Stroke {
        side_weights,
        stroke_side,
        start_marker,
        end_marker,
        id,
        paint: _,
        width,
        align,
        cap,
        start_cap,
        end_cap,
        join,
        miter_limit,
        dash,
        dash_offset,
        center_dashes,
        visible,
        width_profile,
    } = old;
    *side_weights == next.side_weights
        && *stroke_side == next.stroke_side
        && *start_marker == next.start_marker
        && *end_marker == next.end_marker
        && *id == next.id
        && *width == next.width
        && *align == next.align
        && *cap == next.cap
        && *start_cap == next.start_cap
        && *end_cap == next.end_cap
        && *join == next.join
        && *miter_limit == next.miter_limit
        && *dash == next.dash
        && *dash_offset == next.dash_offset
        && *center_dashes == next.center_dashes
        && *visible == next.visible
        && *width_profile == next.width_profile
}

fn same_non_paint_fields(old: &Node, next: &Node, check_paint_fields: bool) -> bool {
    let Node {
        spatial,
        repeat,
        repeat_origin,
        projected_inset_stroke,
        paint_projection,
        vector_brush,
        dynamic_stroke,
        guides,
        text_path,
        path_offset,
        connector,
        board,
        layout_grid,
        layout_grids,
        prototype_overflow,
        fixed_to_viewport,
        sticky_scroll,
        export_settings,
        arc,
        corner_radius,
        constrain_proportions,
        target_aspect_ratio,
        graphic,
        sketch_template,
        sketch_fade,
        derived_path,
        motion_sample,
        derived_text_paint,
        boolean_operation,
        boolean_operand_operation,
        bindings,
        variable_modes,
        style_refs,
        sketch_layer_style_overridden,
        sketch_text_style_overridden,
        mask_type,
        mask_chain,
        id,
        kind,
        name,
        transform,
        width,
        height,
        children,
        visible,
        locked,
        opacity,
        blend,
        fills,
        strokes,
        stroke_weights,
        effects: _,
        radii,
        corner_style,
        corner_styles,
        auto_corners,
        smoothing,
        clip,
        mask,
        points,
        inner_radius,
        network,
        vector_geometry,
        text,
        font_size,
        text_style,
        text_runs,
        layout,
        sizing,
        constraints,
        component,
        component_set,
        component_set_properties,
        component_key,
        instance,
        instance_origin,
        dev_status,
        code_layer,
        sketch_data,
    } = old;
    *code_layer == next.code_layer
        && *sketch_data == next.sketch_data
        && *spatial == next.spatial
        && *repeat == next.repeat
        && *repeat_origin == next.repeat_origin
        && *projected_inset_stroke == next.projected_inset_stroke
        && *paint_projection == next.paint_projection
        && *vector_brush == next.vector_brush
        && *dynamic_stroke == next.dynamic_stroke
        && *guides == next.guides
        && *text_path == next.text_path
        && *path_offset == next.path_offset
        && *connector == next.connector
        && *board == next.board
        && *layout_grid == next.layout_grid
        && *layout_grids == next.layout_grids
        && *prototype_overflow == next.prototype_overflow
        && *fixed_to_viewport == next.fixed_to_viewport
        && *sticky_scroll == next.sticky_scroll
        && *export_settings == next.export_settings
        && *arc == next.arc
        && *corner_radius == next.corner_radius
        && *constrain_proportions == next.constrain_proportions
        && *target_aspect_ratio == next.target_aspect_ratio
        && *graphic == next.graphic
        && *sketch_template == next.sketch_template
        && *sketch_fade == next.sketch_fade
        && *derived_path == next.derived_path
        && *motion_sample == next.motion_sample
        && *derived_text_paint == next.derived_text_paint
        && *boolean_operation == next.boolean_operation
        && *boolean_operand_operation == next.boolean_operand_operation
        && *bindings == next.bindings
        && *variable_modes == next.variable_modes
        && *style_refs == next.style_refs
        && *sketch_layer_style_overridden == next.sketch_layer_style_overridden
        && *sketch_text_style_overridden == next.sketch_text_style_overridden
        && *mask_type == next.mask_type
        && *mask_chain == next.mask_chain
        && *id == next.id
        && *kind == next.kind
        && *name == next.name
        && *transform == next.transform
        && *width == next.width
        && *height == next.height
        && *children == next.children
        && *visible == next.visible
        && *locked == next.locked
        && *blend == next.blend
        && *stroke_weights == next.stroke_weights
        && *radii == next.radii
        && *corner_style == next.corner_style
        && *corner_styles == next.corner_styles
        && *auto_corners == next.auto_corners
        && *smoothing == next.smoothing
        && *clip == next.clip
        && *mask == next.mask
        && *points == next.points
        && *inner_radius == next.inner_radius
        && *network == next.network
        && *vector_geometry == next.vector_geometry
        && *text == next.text
        && *font_size == next.font_size
        && *text_style == next.text_style
        && *text_runs == next.text_runs
        && *layout == next.layout
        && *sizing == next.sizing
        && *constraints == next.constraints
        && *component == next.component
        && *component_set == next.component_set
        && *component_set_properties == next.component_set_properties
        && *component_key == next.component_key
        && *instance == next.instance
        && *instance_origin == next.instance_origin
        && *dev_status == next.dev_status
        && if check_paint_fields {
            *opacity == next.opacity && *fills == next.fills && *strokes == next.strokes
        } else {
            strokes.len() == next.strokes.len()
                && strokes
                    .iter()
                    .zip(&next.strokes)
                    .all(|(s1, s2)| same_stroke_geometry(s1, s2))
        }
}

/// Moving a Sketch backdrop ramp's endpoints changes only its per-pixel
/// radius lookup. The ramp strengths, filter support and mask stay fixed.
pub(crate) fn sketch_backdrop_ramp_only(old: &Node, next: &Node) -> bool {
    let ([before], [after]) = (old.effects.as_slice(), next.effects.as_slice()) else {
        return false;
    };
    if before == after || !before.visible || before.kind != "background-blur" {
        return false;
    }
    let (Some(previous), Some(current)) = (&before.gradient_blur, &after.gradient_blur) else {
        return false;
    };
    if previous.sketch.is_none() {
        return false;
    }
    let mut ramp = previous.clone();
    ramp.start = current.start;
    ramp.end = current.end;
    let mut effect = before.clone();
    effect.gradient_blur = Some(ramp);
    if effect != *after {
        return false;
    }
    same_non_paint_fields(old, next, true)
}

pub(crate) fn paint_change(old: &Node, next: &Node) -> Option<PaintChange> {
    // Rich text paint is expanded into generated children; keep its resolver
    // until those generated dependencies are tracked explicitly.
    if old.kind == "text" || !old.text_runs.is_empty() {
        return None;
    }
    if !same_non_paint_fields(old, next, false) {
        return None;
    }
    if old.effects == next.effects || sketch_backdrop_ramp_only(old, next) {
        return Some(PaintChange::Material);
    }
    // Moving only the center changes radial sample coordinates, not the
    // authored outset, geometry, active-effect flags or backdrop predicates.
    // The compiler still replans each tile for the new sampling center.
    if old.fills == next.fills
        && old.opacity == next.opacity
        && old.strokes == next.strokes
        && old.effects.len() == next.effects.len()
        && old
            .effects
            .iter()
            .zip(&next.effects)
            .all(|(before, after)| {
                if before == after {
                    return true;
                }
                let (Some(mut blur), Some(new_blur)) = (before.zoom_blur, after.zoom_blur) else {
                    return false;
                };
                blur.center = new_blur.center;
                let mut equivalent = before.clone();
                equivalent.zoom_blur = Some(blur);
                equivalent == *after
            })
    {
        return Some(PaintChange::ZoomFocus);
    }
    Some(PaintChange::Bounds)
}

pub(crate) fn apply_paint(target: &mut Node, next: &Node) {
    target.fills = next.fills.clone();
    target.opacity = next.opacity;
    target.effects = next.effects.clone();
    for (stroke, new) in target.strokes.iter_mut().zip(&next.strokes) {
        stroke.paint = new.paint.clone();
    }
}
