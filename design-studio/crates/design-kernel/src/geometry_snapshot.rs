//! Shared immutable device geometry; compilation owns cache mutation, renderers
//! consume the prepared paths/bounds without borrowing fonts or document caches.
use crate::{
    font::Fonts,
    math::{Rect, Transform},
    path::Contour,
    scene::{Document, Node},
    stroke,
};
use std::{collections::HashMap, sync::Arc};
pub(crate) fn pair_control_bounds(
    fill: &crate::path::Path,
    stroke: &crate::path::Path,
    matrix: Transform,
) -> Rect {
    let bounds = fill.control_bounds(matrix);
    if std::ptr::eq(fill, stroke) {
        bounds
    } else {
        bounds.union(stroke.control_bounds(matrix))
    }
}
fn visible_stroke_padding(node: &Node, scale: f64) -> i32 {
    (node
        .strokes
        .iter()
        .filter(|s| s.visible)
        .map(|s| {
            crate::individual_stroke::node_max_stroke_width(node, s)
                * stroke::allowance_scale(s)
                * scale
        })
        .fold(0., f64::max))
    .ceil() as i32
}
fn subtree_effect_halo(doc: &Document, node: &Node, matrix: Transform) -> i32 {
    let mut halo = effect_read_halo(doc, node, matrix);
    for child_id in node.render_children() {
        let Some(child) = doc.nodes.get(child_id) else {
            continue;
        };
        if !child.visible {
            continue;
        }
        halo = halo.max(subtree_effect_halo(
            doc,
            child,
            matrix.concat(child.transform),
        ));
    }
    halo
}
fn account_segments(total: &mut usize, additional: usize) -> Result<(), String> {
    let next = total
        .checked_add(additional)
        .ok_or("Scene path address overflow")?;
    if next > crate::capacity::scene_path_limit() {
        return Err("Scene path budget exceeded".into());
    }
    *total = next;
    Ok(())
}
pub(crate) fn effect_halo(n: &Node, m: Transform) -> i32 {
    let scale = m.max_scale();
    (n.effect_outset(scale) + crate::sketch_shadow_optics::rotated_spread_extra_outset(n, m, scale))
        .ceil() as i32
}
pub(crate) fn effect_read_halo(doc: &Document, n: &Node, m: Transform) -> i32 {
    crate::spatial_blur::read_outset(doc, n, m, m.max_scale()).ceil() as i32
}
fn node_subtree_cullable(doc: &Document, n: &Node) -> bool {
    !n.mask
        && n.outline_mask_node(false).is_none()
        && doc.mask_child(n).is_none()
        && n.boolean_operation.is_none()
        && (!n.clip || (n.kind == "frame" && n.blend == "normal"))
        && n.effects.iter().all(|e| {
            !e.visible
                || matches!(
                    e.kind.as_str(),
                    "shadow" | "inner-shadow" | "blur" | "gaussian-blur" | "background-blur"
                )
        })
}

#[derive(Clone)]
pub(crate) struct Prepared {
    pub(crate) support_culled: bool,
    pub(crate) subtree_cullable: bool,
    pub(crate) leaf_guard_bounds: Option<Rect>,
    pub(crate) fill_bounds: Option<crate::bounds::Bounds>,
    pub(crate) matrix: Transform,
    pub(crate) fill: Arc<Vec<Contour>>,
    pub(crate) fill_program_bounds: Rect,
    pub(crate) strokes: Vec<Arc<Vec<Contour>>>,
    pub(crate) open_strokes: Vec<Arc<Vec<Contour>>>,
    pub(crate) stroke_program_bounds: Vec<Rect>,
    pub(crate) bounds: Rect,
    pub(crate) halo: i32,
    /// Complete subtree count, including cached children, for the same admission budget.
    pub(crate) segments: usize,
}
impl Prepared {
    pub(crate) fn culled(matrix: Transform, fill: Arc<Vec<Contour>>) -> Self {
        Self {
            support_culled: false,
            subtree_cullable: false,
            leaf_guard_bounds: None,
            fill_bounds: None,
            matrix,
            fill,
            fill_program_bounds: Rect::default(),
            strokes: Vec::new(),
            open_strokes: Vec::new(),
            stroke_program_bounds: Vec::new(),
            bounds: Rect::default(),
            halo: 0,
            segments: 0,
        }
    }
}
pub(crate) fn prepare_node_geometry(
    id: &str,
    parent: Transform,
    context: (&Document, &Fonts, Rect, bool),
    paths: &mut HashMap<String, crate::path::SharedPaths>,
    local_strokes: &mut crate::resident_strokes::ResidentStrokes,
    prepared: &mut HashMap<String, Prepared>,
    segments: &mut usize,
) -> Result<Rect, String> {
    prepare_node_geometry_impl(
        id,
        parent,
        context,
        paths,
        local_strokes,
        prepared,
        segments,
        true,
    )
}
pub(crate) fn prepare_node_geometry_with_lines(
    id: &str,
    parent: Transform,
    context: (&Document, &Fonts, Rect, bool),
    paths: &mut HashMap<String, crate::path::SharedPaths>,
    local_strokes: &mut crate::resident_strokes::ResidentStrokes,
    prepared: &mut HashMap<String, Prepared>,
    segments: &mut usize,
    lines: Option<&mut crate::pose_geometry::LineBasisCache>,
) -> Result<Rect, String> {
    prepare_node_geometry_supported::<false>(
        id,
        parent,
        context,
        paths,
        local_strokes,
        prepared,
        segments,
        true,
        None,
        None,
        None,
        None,
        lines,
    )
}
fn prepare_node_geometry_impl(
    id: &str,
    parent: Transform,
    context: (&Document, &Fonts, Rect, bool),
    paths: &mut HashMap<String, crate::path::SharedPaths>,
    local_strokes: &mut crate::resident_strokes::ResidentStrokes,
    prepared: &mut HashMap<String, Prepared>,
    segments: &mut usize,
    early: bool,
) -> Result<Rect, String> {
    prepare_node_geometry_supported::<false>(
        id,
        parent,
        context,
        paths,
        local_strokes,
        prepared,
        segments,
        early,
        None,
        None,
        None,
        None,
        None,
    )
}
/// Leaves whose conservative device box lies inside `guard` already have the
/// contours a tighter flatten would produce: chord replacement runs only
/// outside the guard. Parents stay out of this copy so their aggregate bounds
/// are rebuilt from the tile walk. Unknown or empty support is not proof.
pub(crate) fn reuse_enclosed_leaves(
    doc: &Document,
    wide: &HashMap<String, Prepared>,
    local: &mut HashMap<String, Prepared>,
    support: &crate::world_support::WorldSupport,
    camera: Transform,
    guard: Rect,
) {
    for (id, entry) in wide {
        if entry.support_culled {
            continue;
        }
        let Some(node) = doc.nodes.get(id) else {
            continue;
        };
        if !node.visible || !node.render_children().is_empty() {
            continue;
        }
        if support.enclosed(id, camera, guard) {
            local.insert(id.clone(), entry.clone());
        }
    }
}
pub(crate) fn prepare_node_geometry_indexed(
    id: &str,
    parent: Transform,
    context: (&Document, &Fonts, Rect, bool),
    paths: &mut HashMap<String, crate::path::SharedPaths>,
    local_strokes: &mut crate::resident_strokes::ResidentStrokes,
    prepared: &mut HashMap<String, Prepared>,
    segments: &mut usize,
    support: Option<&crate::world_support::WorldSupport>,
    enclosing_geometry: Option<&HashMap<String, Prepared>>,
    lines: Option<&mut crate::pose_geometry::LineBasisCache>,
) -> Result<Rect, String> {
    prepare_node_geometry_supported::<false>(
        id,
        parent,
        context,
        paths,
        local_strokes,
        prepared,
        segments,
        true,
        support.map(|index| (index, parent)),
        None,
        None,
        enclosing_geometry,
        lines,
    )
}
pub(crate) fn prepare_cpu_frame_geometry(
    id: &str,
    camera: Transform,
    context: (&Document, &Fonts, Rect, bool),
    paths: &mut HashMap<String, crate::path::SharedPaths>,
    strokes: &mut crate::resident_strokes::ResidentStrokes,
    prepared: &mut HashMap<String, Prepared>,
    segments: &mut usize,
    reuse: &mut crate::cpu_frame_plan::FrameGeometry,
    lines: Option<&mut crate::pose_geometry::LineBasisCache>,
) -> Result<Rect, String> {
    prepare_node_geometry_supported::<true>(
        id,
        camera,
        context,
        paths,
        strokes,
        prepared,
        segments,
        true,
        None,
        Some(reuse),
        None,
        None,
        lines,
    )
}
fn prepare_node_geometry_supported<const FRAME: bool>(
    id: &str,
    parent: Transform,
    context: (&Document, &Fonts, Rect, bool),
    paths: &mut HashMap<String, crate::path::SharedPaths>,
    local_strokes: &mut crate::resident_strokes::ResidentStrokes,
    prepared: &mut HashMap<String, Prepared>,
    segments: &mut usize,
    early: bool,
    support: Option<(&crate::world_support::WorldSupport, Transform)>,
    mut reuse: Option<&mut crate::cpu_frame_plan::FrameGeometry>,
    _span_source: Option<&Node>,
    enclosing_geometry: Option<&HashMap<String, Prepared>>,
    mut lines: Option<&mut crate::pose_geometry::LineBasisCache>,
) -> Result<Rect, String> {
    crate::render_cancellation::checkpoint()?;
    if let Some(cached) = prepared.get(id) {
        account_segments(segments, cached.segments)?;
        return Ok(cached.bounds);
    }
    // Consult the enclosing guard only for an actual visit. Prepopulating
    // culled descendants could change the membership of the tile's map.
    let enclosing = enclosing_geometry.and_then(|wide| wide.get(id));
    if let Some(culled) = enclosing.filter(|entry| entry.support_culled) {
        account_segments(segments, culled.segments)?;
        prepared.insert(id.to_owned(), culled.clone());
        return Ok(culled.bounds);
    }
    let start_segments = *segments;
    let (doc, fonts, guard, compatible) = context;
    let n = &doc.nodes[id];
    if !n.visible {
        return Ok(Rect::default());
    }
    if n.render_children().is_empty()
        && let Some(leaf) = enclosing
        && let Some(sb) = leaf.leaf_guard_bounds
    {
        if sb.intersect(guard).empty() {
            prepared.insert(
                id.to_owned(),
                Prepared {
                    support_culled: false,
                    subtree_cullable: leaf.subtree_cullable,
                    leaf_guard_bounds: Some(sb),
                    fill_bounds: None,
                    matrix: leaf.matrix,
                    fill: Arc::new(Vec::new()),
                    fill_program_bounds: Rect::default(),
                    strokes: Vec::new(),
                    open_strokes: Vec::new(),
                    stroke_program_bounds: Vec::new(),
                    bounds: Rect::default(),
                    halo: 0,
                    segments: 0,
                },
            );
            return Ok(Rect::default());
        }
        if !sb.empty()
            && i64::from(sb.x) >= i64::from(guard.x)
            && i64::from(sb.y) >= i64::from(guard.y)
            && i64::from(sb.x) + i64::from(sb.w) <= i64::from(guard.x) + i64::from(guard.w)
            && i64::from(sb.y) + i64::from(sb.h) <= i64::from(guard.y) + i64::from(guard.h)
        {
            account_segments(segments, leaf.segments)?;
            prepared.insert(id.to_owned(), leaf.clone());
            return Ok(leaf.bounds);
        }
    }
    if !n.render_children().is_empty()
        && let Some(wide) = enclosing
        && wide.subtree_cullable
        && !n.clip
        && n.fills.iter().all(|f| !f.visible)
        && n.strokes.iter().all(|s| !s.visible)
        && wide.bounds.intersect(guard).empty()
    {
        prepared.insert(
            id.to_owned(),
            Prepared {
                support_culled: false,
                subtree_cullable: true,
                leaf_guard_bounds: None,
                fill_bounds: wide.fill_bounds,
                matrix: wide.matrix,
                fill: Arc::clone(&wide.fill),
                fill_program_bounds: wide.fill_program_bounds,
                strokes: wide.strokes.clone(),
                open_strokes: wide.open_strokes.clone(),
                stroke_program_bounds: wide.stroke_program_bounds.clone(),
                bounds: Rect::default(),
                halo: 0,
                segments: 0,
            },
        );
        return Ok(Rect::default());
    }
    let leaf_outside = if let Some((index, camera)) = support
        && let Some(leaf) = enclosing.filter(|_| n.render_children().is_empty())
    {
        let (outside, enclosed) = index.tile_leaf_support(id, camera, guard);
        if enclosed {
            // Only visited leaves with a complete support box have the
            // exact contours a tighter guard would produce.
            account_segments(segments, leaf.segments)?;
            prepared.insert(id.to_owned(), leaf.clone());
            return Ok(leaf.bounds);
        }
        Some(outside)
    } else {
        None
    };
    let matrix = parent.concat(n.transform);
    if matrix.0.iter().any(|v| !v.is_finite() || v.abs() > 1e12) {
        return Err("Composed transform exceeds precision budget".into());
    }
    let same_wide = enclosing.filter(|wide| !wide.support_culled && wide.matrix == matrix);
    if FRAME
        && let Some(hit) = reuse
            .as_deref()
            .and_then(|cache| cache.get(n, matrix, guard))
    {
        account_segments(segments, hit.segments)?;
        let bounds = hit.bounds;
        prepared.insert(id.to_owned(), hit);
        return Ok(bounds);
    }
    let own_cullable = node_subtree_cullable(doc, n);
    let culled = leaf_outside
        .unwrap_or_else(|| support.is_some_and(|(index, camera)| index.culls(id, camera, guard)));
    if culled {
        prepared.insert(
            id.to_owned(),
            Prepared {
                support_culled: true,
                subtree_cullable: own_cullable,
                leaf_guard_bounds: None,
                fill_bounds: None,
                matrix,
                fill: Arc::new(Vec::new()),
                fill_program_bounds: Rect::default(),
                strokes: Vec::new(),
                open_strokes: Vec::new(),
                stroke_program_bounds: Vec::new(),
                bounds: Rect::default(),
                halo: 0,
                segments: 0,
            },
        );
        return Ok(Rect::default());
    }
    let scale = matrix.max_scale().max(1e-6);
    if early && !paths.contains_key(id) {
        if let Some(bounds) = crate::geometry_support::leaf_control_bounds(n, matrix) {
            let halo = if compatible {
                n.effect_outset(scale)
                    + crate::sketch_shadow_optics::rotated_spread_extra_outset(n, matrix, scale)
            } else {
                crate::spatial_blur::read_outset(doc, n, matrix, scale)
            };
            let stroke = n
                .strokes
                .iter()
                .filter(|s| s.visible)
                .map(|s| {
                    crate::individual_stroke::node_max_stroke_width(n, s)
                        * stroke::allowance_scale(s)
                        * scale
                })
                .fold(0., f64::max);
            if halo.is_finite() && halo.ceil() <= 16_000_000. && stroke.is_finite() {
                let padding = (halo.ceil() as i32)
                    .saturating_add(stroke.ceil() as i32)
                    .saturating_add(2);
                let early_bounds = bounds.expand(padding);
                if early_bounds.intersect(guard).empty() {
                    let cached_sb = (!bounds.empty()
                        && bounds.x.abs() < 536_000_000
                        && bounds.y.abs() < 536_000_000
                        && i64::from(bounds.w) < 536_000_000
                        && i64::from(bounds.h) < 536_000_000)
                        .then_some(early_bounds);
                    prepared.insert(
                        id.to_owned(),
                        Prepared {
                            support_culled: false,
                            subtree_cullable: own_cullable,
                            leaf_guard_bounds: cached_sb,
                            fill_bounds: None,
                            matrix,
                            fill: Arc::new(Vec::new()),
                            fill_program_bounds: Rect::default(),
                            strokes: Vec::new(),
                            open_strokes: Vec::new(),
                            stroke_program_bounds: Vec::new(),
                            bounds: Rect::default(),
                            halo: 0,
                            segments: 0,
                        },
                    );
                    return Ok(Rect::default());
                }
            }
        }
    }
    // A clipped frame cannot expose descendants outside its own clip. The
    // prepare guard already contains the page's effect halo, so a frame box
    // that misses the guard also misses with its own shadow or blur. Stroke
    // padding is not part of that halo. Reject the branch before shaping text.
    if n.kind == "frame"
        && n.clip
        && !n.mask
        && n.blend == "normal"
        && n.boolean_operation.is_none()
    {
        if let Some(bounds) = crate::geometry_support::primitive_device_box(n, matrix) {
            let stroke = n
                .strokes
                .iter()
                .filter(|s| s.visible)
                .map(|s| {
                    crate::individual_stroke::node_max_stroke_width(n, s)
                        * stroke::allowance_scale(s)
                        * scale
                })
                .fold(0., f64::max);
            if stroke.is_finite() {
                let padding = (stroke.ceil() as i32).saturating_add(2);
                // Descendant effects can extend past the clip by their own
                // device halo. The box already misses the guard; add that
                // reach before skipping the branch.
                if bounds.expand(padding).intersect(guard).empty() {
                    let wide_culled = same_wide.is_some_and(|wide| {
                        wide.fill_program_bounds.empty()
                            && n.render_children()
                                .iter()
                                .find(|cid| doc.nodes.get(*cid).is_some_and(|c| c.visible))
                                .is_some_and(|cid| {
                                    enclosing_geometry.is_some_and(|map| !map.contains_key(cid))
                                })
                    });
                    if wide_culled
                        || bounds
                            .expand(padding.saturating_add(subtree_effect_halo(doc, n, matrix)))
                            .intersect(guard)
                            .empty()
                    {
                        if FRAME && let Some(cache) = reuse.as_deref_mut() {
                            cache.cull(n, matrix, bounds);
                        }
                        prepared.insert(
                            id.to_owned(),
                            Prepared {
                                support_culled: false,
                                subtree_cullable: own_cullable,
                                leaf_guard_bounds: None,
                                fill_bounds: None,
                                matrix,
                                fill: Arc::new(Vec::new()),
                                fill_program_bounds: Rect::default(),
                                strokes: Vec::new(),
                                open_strokes: Vec::new(),
                                stroke_program_bounds: Vec::new(),
                                bounds: Rect::default(),
                                halo: 0,
                                segments: 0,
                            },
                        );
                        return Ok(Rect::default());
                    }
                }
            }
        }
    }
    // A neutral clipped frame cannot expose any descendant outside its own
    // clip. Reject the whole branch before shaping text/building paths in it.
    // The guard already contains the caller's complete backdrop/effect halo.
    let mut neutral_local_paths = None;
    let mut neutral_stroke_padding = None;
    if n.kind == "frame"
        && n.clip
        && !n.mask
        && n.blend == "normal"
        && n.effects.iter().all(|effect| !effect.visible)
    {
        let stroke_padding = visible_stroke_padding(n, scale);
        let bound = if let Some(cached) = paths.get(id) {
            let (fill, stroke_path) = cached.pair();
            pair_control_bounds(fill, stroke_path, matrix)
        } else {
            let local = n.local_paths()?;
            let (fill, stroke_path) = local.pair();
            let bound = pair_control_bounds(fill, stroke_path, matrix);
            neutral_local_paths = Some(local);
            bound
        }
        .expand(stroke_padding.saturating_add(2));
        neutral_stroke_padding = Some(stroke_padding);
        if bound.intersect(guard).empty() {
            if FRAME && let Some(cache) = reuse.as_deref_mut() {
                cache.cull(n, matrix, bound);
            }
            prepared.insert(
                id.to_owned(),
                Prepared {
                    support_culled: false,
                    subtree_cullable: own_cullable,
                    leaf_guard_bounds: None,
                    fill_bounds: None,
                    matrix,
                    fill: Arc::new(Vec::new()),
                    fill_program_bounds: Rect::default(),
                    strokes: Vec::new(),
                    open_strokes: Vec::new(),
                    stroke_program_bounds: Vec::new(),
                    bounds: Rect::default(),
                    halo: 0,
                    segments: 0,
                },
            );
            return Ok(Rect::default());
        }
    }
    if !paths.contains_key(id) {
        let p = if let Some(local) = neutral_local_paths {
            local
        } else if n.kind == "text" {
            crate::path::LocalPaths::Text(fonts.node_path_shared(n)?)
        } else {
            n.local_paths()?
        };
        paths.insert(id.to_owned(), Arc::new(p));
    }
    let (fill_path, stroke_path) = paths[id].pair();
    let conservative = pair_control_bounds(fill_path, stroke_path, matrix);
    // Reject in floating point before conversion or padding arithmetic.
    let halo_value = if compatible {
        n.effect_outset(scale)
            + crate::sketch_shadow_optics::rotated_spread_extra_outset(n, matrix, scale)
    } else {
        crate::spatial_blur::read_outset(doc, n, matrix, scale)
    };
    // Bounds/flattening guards allocate no pixels. Limit their coordinates,
    // and let the renderer admit the actual intersecting effect surfaces.
    if !halo_value.is_finite() || halo_value.ceil() > 16_000_000. {
        return Err("Effect expansion exceeds device coordinate budget".into());
    }
    let own_halo = halo_value.ceil() as i32;
    let padding = own_halo
        .saturating_add(neutral_stroke_padding.unwrap_or_else(|| visible_stroke_padding(n, scale)))
        .saturating_add(2);
    let support_bounds = if n.children.is_empty() {
        conservative.expand(padding)
    } else {
        Rect::default()
    };
    let leaf_guard_bounds = (n.children.is_empty()
        && !conservative.empty()
        && conservative.x.abs() < 536_000_000
        && conservative.y.abs() < 536_000_000
        && i64::from(conservative.w) < 536_000_000
        && i64::from(conservative.h) < 536_000_000)
        .then_some(support_bounds);
    if n.children.is_empty() && support_bounds.intersect(guard).empty() {
        if FRAME && let Some(cache) = reuse.as_deref_mut() {
            cache.cull(n, matrix, support_bounds);
        }
        prepared.insert(
            id.to_owned(),
            Prepared {
                support_culled: false,
                subtree_cullable: own_cullable,
                leaf_guard_bounds,
                fill_bounds: None,
                matrix,
                fill: Arc::new(Vec::new()),
                fill_program_bounds: Rect::default(),
                strokes: Vec::new(),
                open_strokes: Vec::new(),
                stroke_program_bounds: Vec::new(),
                bounds: Rect::default(),
                halo: 0,
                segments: 0,
            },
        );
        return Ok(Rect::default());
    }
    let flatten_fill = |path: &crate::path::Path| -> Result<Vec<crate::path::Contour>, String> {
        let _span = crate::drag_profile::Span::fill_flatten();
        let fill = path.flatten_for_fill(
            matrix,
            if compatible {
                0.0001220703125
            } else {
                0.015625
            },
            guard,
            compatible,
        )?;
        crate::drag_profile::add_fill_points(fill.iter().map(|contour| contour.points.len()).sum());
        Ok(fill)
    };
    let wide_built = same_wide.filter(|wide| !wide.fill_program_bounds.empty());
    let guard_independent_fill = _span_source.is_none()
        && fill_path.commands.iter().all(|c| {
            !matches!(
                c,
                crate::path::Command::Quad(..)
                    | crate::path::Command::Cubic(..)
                    | crate::path::Command::SmoothCorner(..)
            )
        });
    let (fill, mut bound, fill_program_bounds) =
        if let Some(wide) = wide_built.filter(|_| guard_independent_fill) {
            let bound = if wide.fill.is_empty() {
                Rect::default()
            } else {
                wide.fill_program_bounds.expand(-1)
            };
            (Arc::clone(&wide.fill), bound, wide.fill_program_bounds)
        } else {
            let mut fill = if let Some(lines) = lines.as_deref_mut() {
                if let Some(projected) = lines.project(id, &paths[id], matrix) {
                    projected
                } else {
                    let fill = flatten_fill(fill_path)?;
                    lines.observe(id, &paths[id], matrix, &fill);
                    fill
                }
            } else {
                flatten_fill(fill_path)?
            };
            // Analytic Sketch text uses a FreeType mask. Figma profiles keep the
            // outlines; WASM has no FreeType and also keeps them.
            if !compatible {
                if let Some(round) = crate::sketch_round::fill(doc, n, matrix) {
                    fill = round;
                }
                #[cfg(not(target_arch = "wasm32"))]
                let span_mask = _span_source.and_then(|source| {
                    crate::font_splash::device_mask_from_layout(source, fonts, matrix)
                });
                #[cfg(target_arch = "wasm32")]
                let span_mask = None;
                if let Some(mask) =
                    span_mask.or_else(|| crate::font_splash::sketch_device_mask(n, fonts, matrix))
                {
                    fill = mask;
                }
            }
            let bound = Rect::from_points(fill.iter().flat_map(|p| p.points.iter().copied()));
            let fill_program_bounds = bound.expand(1);
            (Arc::new(fill), bound, fill_program_bounds)
        };
    let (strokes, open_strokes, stroke_program_bounds) = if let Some(wide) =
        wide_built.filter(|wide| {
            wide.strokes.len() == n.strokes.len()
                && wide.stroke_program_bounds.len() == n.strokes.len()
        }) {
        for ((outline, open), &sb) in wide
            .strokes
            .iter()
            .zip(
                wide.open_strokes
                    .iter()
                    .map(Some)
                    .chain(std::iter::repeat(None)),
            )
            .zip(&wide.stroke_program_bounds)
        {
            if (!outline.is_empty() || open.is_some_and(|o| !o.is_empty())) && !sb.empty() {
                bound = bound.union(sb.expand(-1));
            }
        }
        (
            wide.strokes.clone(),
            wide.open_strokes.clone(),
            wide.stroke_program_bounds.clone(),
        )
    } else {
        let mut strokes = Vec::new();
        let mut open_strokes: Vec<Arc<Vec<Contour>>> = Vec::new();
        let mut stroke_program_bounds = Vec::new();
        let has_open_subpath = !fill_path.commands.is_empty()
            && stroke_path
                .commands
                .chunk_by(|_, next| !matches!(next, crate::path::Command::Move(_)))
                .any(|contour| {
                    !contour.is_empty()
                        && !matches!(contour.last(), Some(crate::path::Command::Close))
                });
        for s in &n.strokes {
            if !crate::individual_stroke::stroke_has_ink(n, s) {
                strokes.push(Arc::new(Vec::new()));
                if !open_strokes.is_empty() {
                    open_strokes.push(Arc::new(Vec::new()));
                }
                stroke_program_bounds.push(Rect::default());
                continue;
            }
            let stroke_tol = if compatible {
                0.0009765625 / scale
            } else {
                0.125 / scale
            };
            let (outline, open_outline) = if let Some(weights) =
                crate::individual_stroke::weights_for(n, s)
            {
                (
                    crate::individual_stroke::device_outline(
                        n, s, matrix, scale, compatible, weights,
                    )?,
                    Vec::new(),
                )
            } else if n.clips_separate_stroke_to_fill() && !fill.is_empty() && s.align != "center" {
                let local_lines = stroke_path.flatten(Transform::default(), stroke_tol.min(1.))?;
                let mut outline = stroke::expand_clipped_to_fill(&local_lines, s, stroke_tol, 0.)?;
                for c in &mut outline {
                    for p in &mut c.points {
                        *p = matrix.point(*p);
                    }
                }
                (outline, Vec::new())
            } else if has_open_subpath && s.align != "center" {
                let local_lines = stroke_path.flatten(Transform::default(), stroke_tol.min(1.))?;
                let (closed_lines, open_lines): (Vec<_>, Vec<_>) =
                    local_lines.into_iter().partition(|c| c.closed);
                let mut closed_outline = if closed_lines.is_empty() {
                    Vec::new()
                } else {
                    stroke::expand(&closed_lines, s, stroke_tol, 0.)?
                };
                for c in &mut closed_outline {
                    for p in &mut c.points {
                        *p = matrix.point(*p);
                    }
                }
                let mut open_outline = if open_lines.is_empty() {
                    Vec::new()
                } else {
                    stroke::expand(&open_lines, s, stroke_tol, 0.)?
                };
                for c in &mut open_outline {
                    for p in &mut c.points {
                        *p = matrix.point(*p);
                    }
                }
                (closed_outline, open_outline)
            } else {
                let local = local_strokes.get_with_network(
                    &paths[id],
                    n.network.as_deref(),
                    s,
                    stroke_tol.min(1.),
                    stroke_tol,
                )?;
                let _span = crate::drag_profile::Span::stroke_transform();
                let mut outline = (*local).clone();
                for c in &mut outline {
                    for p in &mut c.points {
                        *p = matrix.point(*p);
                    }
                }
                (outline, Vec::new())
            };
            crate::drag_profile::add_stroke_points(
                outline
                    .iter()
                    .chain(open_outline.iter())
                    .map(|contour| contour.points.len())
                    .sum(),
            );
            let stroke_bounds = Rect::from_points(
                outline
                    .iter()
                    .chain(open_outline.iter())
                    .flat_map(|c| c.points.iter().copied()),
            );
            bound = bound.union(stroke_bounds);
            stroke_program_bounds.push(stroke_bounds.expand(1));
            if !open_outline.is_empty() && open_strokes.is_empty() {
                open_strokes.resize_with(strokes.len(), || Arc::new(Vec::new()));
            }
            if !open_strokes.is_empty() {
                open_strokes.push(Arc::new(open_outline));
            }
            strokes.push(Arc::new(outline));
        }
        (strokes, open_strokes, stroke_program_bounds)
    };
    let fill_bounds = wide_built.map_or_else(
        || crate::bounds::path_bounds(fill_path, matrix),
        |wide| wide.fill_bounds,
    );
    let own = bound;
    let mut child_bounds = Rect::default();
    #[cfg(not(target_arch = "wasm32"))]
    let span_source = if !compatible && n.derived_text_paint {
        crate::font_splash::derived_span_source(doc, n)
    } else {
        None
    };
    #[cfg(target_arch = "wasm32")]
    let span_source = None;
    for child in n.render_children() {
        child_bounds = child_bounds.union(prepare_node_geometry_supported::<FRAME>(
            child,
            matrix,
            context,
            paths,
            local_strokes,
            prepared,
            segments,
            early,
            support,
            reuse.as_deref_mut(),
            span_source,
            enclosing_geometry,
            lines.as_deref_mut(),
        )?);
    }
    if n.clip && !own.empty() {
        child_bounds = child_bounds.intersect(own);
    }
    bound = bound.union(child_bounds);
    let halo = own_halo;
    if !bound.empty() {
        bound = bound.expand(halo + 2);
    }
    for contour in fill
        .iter()
        .chain(strokes.iter().flat_map(|s| s.iter()))
        .chain(open_strokes.iter().flat_map(|s| s.iter()))
    {
        account_segments(segments, contour.points.len())?;
    }
    let halo = halo.saturating_add(
        n.children
            .iter()
            .filter_map(|id| prepared.get(id))
            .map(|p| p.halo)
            .max()
            .unwrap_or(0),
    );
    // This is geometry metadata, not a surface allocation. Actual CPU/GPU
    // admission happens after regional dependency clipping.
    if halo > 16_000_000 {
        return Err("Nested effect expansion exceeds device coordinate budget".into());
    }
    let subtree_cullable = own_cullable
        && n.render_children().iter().all(|cid| {
            !doc.nodes[cid].visible || prepared.get(cid).is_some_and(|p| p.subtree_cullable)
        });
    prepared.insert(
        id.to_owned(),
        Prepared {
            support_culled: false,
            subtree_cullable,
            leaf_guard_bounds,
            fill_bounds,
            matrix,
            fill,
            fill_program_bounds,
            strokes,
            open_strokes,
            stroke_program_bounds,
            bounds: bound,
            halo,
            segments: *segments - start_segments,
        },
    );
    if FRAME
        && n.children.is_empty()
        && !(n.kind == "frame" && n.clip)
        && let Some(cache) = reuse
    {
        cache.shape(n, support_bounds, guard, paths[id].pair().0, &prepared[id]);
    }
    Ok(bound)
}

#[cfg(test)]
mod source_capacity_tests {
    use super::*;
    #[test]
    #[cfg(not(target_arch = "wasm32"))]
    fn native_sources_count_every_path_without_the_ordinary_two_million_quota() {
        let mut count = 2_000_000;
        assert_eq!(
            account_segments(&mut count, 1).unwrap_err(),
            "Scene path budget exceeded"
        );
        crate::capacity::with_source_storage_scope(true, || {
            account_segments(&mut count, 3_000_000).unwrap();
            assert_eq!(count, 5_000_000);
            count = usize::MAX;
            assert_eq!(
                account_segments(&mut count, 1).unwrap_err(),
                "Scene path address overflow"
            );
        });
        let mut normal = 2_000_000;
        assert!(account_segments(&mut normal, 1).is_err());
    }
}

#[cfg(test)]
mod early_support_tests {
    use super::*;
    use serde_json::json;
    fn fixture() -> Document {
        let mut doc: Document =
            serde_json::from_value(json!({"schemaVersion":16,"id":"d","name":"support",
            "pages":[{"id":"p","name":"p","children":[],"background":"#ffffff"}],"nodes":{}}))
            .unwrap();
        let node:Node=serde_json::from_value(json!({"id":"n","kind":"vector","width":20,"height":20,
            "fills":[{"kind":"solid","color":"#123456"}],
            "vectorGeometry":{"fillRule":"nonzero","fill":[{"move":[0.,0.]},{"cubic":[-2.,6.,24.,6.,20.,20.]},{"line":[0.,20.]},"close"]}})).unwrap();
        for i in 0..1001 {
            let mut n = node.clone();
            n.id = format!("n{i}");
            n.transform = Transform([
                1.,
                0.,
                0.,
                1.,
                if i == 0 { 0. } else { 10000. + i as f64 * 24. },
                0.,
            ]);
            doc.pages[0].children.push(n.id.clone());
            doc.nodes.insert(n.id.clone(), n);
        }
        doc
    }
    fn prepare(
        doc: &Document,
        camera: Transform,
        guard: Rect,
        early: bool,
    ) -> (HashMap<String, Prepared>, usize) {
        let fonts = Fonts::new();
        let mut paths = HashMap::new();
        let mut strokes = Default::default();
        let mut prepared = HashMap::new();
        let mut segments = 0;
        for root in &doc.pages[0].children {
            prepare_node_geometry_impl(
                root,
                camera,
                (doc, &fonts, guard, true),
                &mut paths,
                &mut strokes,
                &mut prepared,
                &mut segments,
                early,
            )
            .unwrap();
        }
        (prepared, paths.len())
    }
    #[test]
    fn uniform_primitive_paths_cache_one_command_buffer() {
        let doc: Document = serde_json::from_value(json!({
            "schemaVersion": 16, "id": "d-uniform", "name": "uniform",
            "pages": [{"id": "p", "name": "p", "children": ["box"], "background": "#ffffff"}],
            "nodes": {"box": {"id": "box", "kind": "rectangle", "width": 40., "height": 30.,
                "fills": [{"kind": "solid", "color": "#123456"}]}}
        }))
        .unwrap();
        let fonts = Fonts::new();
        let mut paths = HashMap::new();
        let mut strokes = Default::default();
        let mut prepared = HashMap::new();
        let mut segments = 0;
        prepare_node_geometry_impl(
            "box",
            Transform::default(),
            (&doc, &fonts, Rect::new(-8, -8, 80, 80), true),
            &mut paths,
            &mut strokes,
            &mut prepared,
            &mut segments,
            false,
        )
        .unwrap();
        let cached = &paths["box"];
        let (fill, stroke) = cached.pair();
        assert!(matches!(
            cached.as_ref(),
            crate::path::LocalPaths::Uniform(_)
        ));
        assert_eq!(fill as *const _, stroke as *const _);
        assert!(!fill.commands.is_empty());

        let line: Node =
            serde_json::from_value(json!({"id": "l", "kind": "line", "width": 10., "height": 20.}))
                .unwrap();
        let line_paths = line.local_paths().unwrap();
        let (line_fill, line_stroke) = line_paths.pair();
        assert!(matches!(line_paths, crate::path::LocalPaths::Owned(_)));
        assert!(line_fill.commands.is_empty());
        assert!(!line_stroke.commands.is_empty());
    }
    #[test]
    fn distant_authored_curves_do_not_materialize_paths_and_keep_exact_prepared_output() {
        let doc = fixture();
        let (reference, old_paths) =
            prepare(&doc, Transform::default(), Rect::new(-1, -1, 66, 66), false);
        let (candidate, new_paths) =
            prepare(&doc, Transform::default(), Rect::new(-1, -1, 66, 66), true);
        assert_eq!(old_paths, 1001);
        assert_eq!(new_paths, 1);
        for (id, a) in reference {
            let b = &candidate[&id];
            assert_eq!(a.bounds, b.bounds);
            assert_eq!(a.matrix, b.matrix);
            assert_eq!(a.halo, b.halo);
            assert_eq!(a.segments, b.segments);
            assert_eq!(
                serde_json::to_vec(&*a.fill).unwrap(),
                serde_json::to_vec(&*b.fill).unwrap()
            );
        }
    }
    #[test]
    fn transformed_curve_and_shadow_neighbourhoods_keep_the_original_geometry() {
        let mut doc = fixture();
        doc.pages[0].children.truncate(1);
        doc.nodes.retain(|id, _| id == "n0");
        let n = doc.nodes.get_mut("n0").unwrap();
        n.effects = serde_json::from_value(
            json!([{"kind":"shadow","radius":8,"x":12,"y":-3,"color":"#000000"}]),
        )
        .unwrap();
        for x in [-60., -30., -12.5, 0., 63.5, 90.] {
            for angle in [-0.4_f64, 0., 0.7] {
                let camera = Transform([
                    angle.cos(),
                    angle.sin(),
                    -angle.sin(),
                    angle.cos(),
                    x,
                    12.375,
                ]);
                let (a, _) = prepare(&doc, camera, Rect::new(-1, -1, 66, 66), false);
                let (b, _) = prepare(&doc, camera, Rect::new(-1, -1, 66, 66), true);
                assert_eq!(a["n0"].bounds, b["n0"].bounds);
                assert_eq!(
                    serde_json::to_vec(&*a["n0"].fill).unwrap(),
                    serde_json::to_vec(&*b["n0"].fill).unwrap()
                );
            }
        }
    }
    #[test]
    fn a_distant_clip_frame_with_a_shadow_does_not_build_descendant_paths() {
        let mut doc: Document = serde_json::from_value(json!({"schemaVersion":16,"id":"d","name":"support",
            "pages":[{"id":"p","name":"p","children":["frame"],"background":"#ffffff"}],"nodes":{}})).unwrap();
        let mut frame: Node = serde_json::from_value(
            json!({"id":"frame","kind":"frame","width":100,"height":80,"clip":true,
            "effects":[{"kind":"shadow","visible":true,"radius":8,"x":4,"y":6,"color":"#000000"}]}),
        )
        .unwrap();
        frame.children.push("child".into());
        frame.transform = Transform([1., 0., 0., 1., 5000., 5000.]);
        let child: Node =
            serde_json::from_value(json!({"id":"child","kind":"rectangle","width":40,"height":20}))
                .unwrap();
        doc.nodes.insert(frame.id.clone(), frame);
        doc.nodes.insert(child.id.clone(), child);
        let (prepared, paths) = prepare(&doc, Transform::default(), Rect::new(0, 0, 64, 64), true);
        assert_eq!(paths, 0, "descendant geometry was built");
        assert!(prepared["frame"].fill.is_empty());
        assert!(prepared["frame"].bounds.empty());
    }
    #[test]
    fn enclosing_guard_reuses_straddling_polygons_strokes_and_offscreen_clipped_frames_bit_identically()
     {
        let doc: Document = serde_json::from_value(json!({
            "schemaVersion": 16,
            "id": "d-enclosing",
            "name": "enclosing reuse",
            "pages": [{"id": "p", "name": "p", "children": ["distant_frame", "straddle_rect", "straddle_individual_stroke", "straddle_ellipse", "straddle_curve"], "background": "#ffffff"}],
            "nodes": {
                "distant_frame": {
                    "id": "distant_frame", "kind": "frame", "width": 120, "height": 90, "clip": true,
                    "transform": [1., 0., 0., 1., 6000., 6000.],
                    "children": ["distant_child"],
                    "effects": [{"kind": "shadow", "visible": true, "radius": 6, "x": 2, "y": 3, "color": "#000000"}]
                },
                "distant_child": {
                    "id": "distant_child", "kind": "rectangle", "width": 50, "height": 40,
                    "fills": [{"kind": "solid", "color": "#ff0000"}],
                    "effects": [{"kind": "blur", "visible": true, "radius": 8, "color": "#000000"}]
                },
                "straddle_rect": {
                    "id": "straddle_rect", "kind": "rectangle", "width": 40, "height": 30,
                    "transform": [1., 0., 0., 1., -4., -3.],
                    "fills": [{"kind": "solid", "color": "#114488"}],
                    "strokes": [
                        {"visible": true, "width": 2., "align": "center", "paint": {"kind": "solid", "color": "#222222"}},
                        {"visible": false, "width": 4., "align": "inside", "paint": {"kind": "solid", "color": "#999999"}}
                    ]
                },
                "straddle_individual_stroke": {
                    "id": "straddle_individual_stroke", "kind": "rectangle", "width": 32, "height": 24,
                    "transform": [1., 0., 0., 1., -2., -2.],
                    "strokeTopWeight": 3., "strokeRightWeight": 1., "strokeBottomWeight": 2., "strokeLeftWeight": 0.,
                    "fills": [{"kind": "solid", "color": "#336699"}],
                    "strokes": [{"visible": true, "width": 2., "align": "inside", "paint": {"kind": "solid", "color": "#111111"}}]
                },
                "straddle_ellipse": {
                    "id": "straddle_ellipse", "kind": "ellipse", "width": 36, "height": 28,
                    "transform": [1., 0., 0., 1., 2., 1.],
                    "fills": [{"kind": "solid", "color": "#228844"}],
                    "strokes": [{"visible": true, "width": 1.5, "align": "outside", "paint": {"kind": "solid", "color": "#111111"}}]
                },
                "straddle_curve": {
                    "id": "straddle_curve", "kind": "vector", "width": 50, "height": 40,
                    "fills": [{"kind": "solid", "color": "#882244"}],
                    "strokes": [{"visible": true, "width": 1.25, "align": "center", "paint": {"kind": "solid", "color": "#333333"}}],
                    "vectorGeometry": {"fillRule": "nonzero", "fill": [{"move": [0., 0.]}, {"cubic": [12., -6., 38., 46., 50., 40.]}, {"line": [0., 40.]}, "close"]}
                }
            }
        })).unwrap();
        let fonts = Fonts::new();
        let camera = Transform([64., 0., 0., 64., 0., 0.]);
        let wide_guard = Rect::new(-512, -512, 3072, 3072);
        let tile_guard = Rect::new(0, 0, 514, 514);

        let mut wide_paths = HashMap::new();
        let mut wide_strokes = Default::default();
        let mut wide = HashMap::new();
        let mut wide_segments = 0;
        for root in &doc.pages[0].children {
            prepare_node_geometry_indexed(
                root,
                camera,
                (&doc, &fonts, wide_guard, false),
                &mut wide_paths,
                &mut wide_strokes,
                &mut wide,
                &mut wide_segments,
                None,
                None,
                None,
            )
            .unwrap();
        }
        assert!(!wide_paths.contains_key("distant_child"));

        let mut reused = HashMap::new();
        let mut reused_segments = 0;
        for root in &doc.pages[0].children {
            prepare_node_geometry_indexed(
                root,
                camera,
                (&doc, &fonts, tile_guard, false),
                &mut wide_paths,
                &mut wide_strokes,
                &mut reused,
                &mut reused_segments,
                None,
                Some(&wide),
                None,
            )
            .unwrap();
        }
        assert!(!wide_paths.contains_key("distant_child"));
        assert!(Arc::ptr_eq(
            &reused["straddle_rect"].fill,
            &wide["straddle_rect"].fill
        ));
        assert!(Arc::ptr_eq(
            &reused["straddle_rect"].strokes[0],
            &wide["straddle_rect"].strokes[0]
        ));
        assert!(Arc::ptr_eq(
            &reused["straddle_individual_stroke"].strokes[0],
            &wide["straddle_individual_stroke"].strokes[0]
        ));
        assert!(Arc::ptr_eq(
            &reused["straddle_ellipse"].fill,
            &wide["straddle_ellipse"].fill
        ));
        assert!(Arc::ptr_eq(
            &reused["straddle_curve"].strokes[0],
            &wide["straddle_curve"].strokes[0]
        ));

        let mut fresh_paths = HashMap::new();
        let mut fresh_strokes = Default::default();
        let mut fresh = HashMap::new();
        let mut fresh_segments = 0;
        for root in &doc.pages[0].children {
            prepare_node_geometry_indexed(
                root,
                camera,
                (&doc, &fonts, tile_guard, false),
                &mut fresh_paths,
                &mut fresh_strokes,
                &mut fresh,
                &mut fresh_segments,
                None,
                None,
                None,
            )
            .unwrap();
        }
        assert_eq!(reused_segments, fresh_segments);
        assert_eq!(reused.len(), fresh.len());
        for (id, expected) in &fresh {
            let actual = &reused[id];
            assert_eq!(actual.bounds, expected.bounds, "bounds mismatch on {id}");
            assert_eq!(
                serde_json::to_vec(&actual.fill_bounds).unwrap(),
                serde_json::to_vec(&expected.fill_bounds).unwrap(),
                "fill_bounds mismatch on {id}"
            );
            assert_eq!(
                actual.fill_program_bounds, expected.fill_program_bounds,
                "fill_program_bounds mismatch on {id}"
            );
            assert_eq!(
                actual.stroke_program_bounds, expected.stroke_program_bounds,
                "stroke_program_bounds mismatch on {id}"
            );
            assert_eq!(actual.halo, expected.halo, "halo mismatch on {id}");
            assert_eq!(
                actual.segments, expected.segments,
                "segments mismatch on {id}"
            );
            assert_eq!(
                serde_json::to_vec(&*actual.fill).unwrap(),
                serde_json::to_vec(&*expected.fill).unwrap(),
                "fill mismatch on {id}"
            );
            for (s_idx, (sa, sb)) in actual.strokes.iter().zip(&expected.strokes).enumerate() {
                assert_eq!(
                    serde_json::to_vec(&**sa).unwrap(),
                    serde_json::to_vec(&**sb).unwrap(),
                    "stroke {s_idx} mismatch on {id}"
                );
            }
        }
    }

    #[test]
    fn neutral_clipped_frame_reuses_cached_path_and_keeps_identical_prepared_output() {
        let doc: Document = serde_json::from_value(json!({
            "schemaVersion": 16,
            "id": "d-neutral-clip",
            "name": "neutral clip",
            "pages": [{"id": "p", "name": "p", "children": ["frame"], "background": "#ffffff"}],
            "nodes": {
                "frame": {
                    "id": "frame",
                    "kind": "frame",
                    "width": 80.,
                    "height": 60.,
                    "clip": true,
                    "fills": [{"kind": "solid", "color": "#123456"}],
                    "strokes": [{
                        "visible": true,
                        "width": 2.,
                        "align": "inside",
                        "paint": {"kind": "solid", "color": "#222222"}
                    }]
                }
            }
        }))
        .unwrap();
        let fonts = Fonts::new();
        let camera = Transform::default();
        let guard = Rect::new(0, 0, 64, 64);

        let mut fresh_paths = HashMap::new();
        let mut fresh_strokes = Default::default();
        let mut fresh = HashMap::new();
        let mut fresh_segments = 0;
        let fresh_rect = prepare_node_geometry_impl(
            "frame",
            camera,
            (&doc, &fonts, guard, true),
            &mut fresh_paths,
            &mut fresh_strokes,
            &mut fresh,
            &mut fresh_segments,
            false,
        )
        .unwrap();

        let cached = Arc::new(doc.nodes["frame"].local_paths().unwrap());
        let mut cached_paths = HashMap::from([("frame".to_owned(), Arc::clone(&cached))]);
        let mut cached_strokes = Default::default();
        let mut cached_prepared = HashMap::new();
        let mut cached_segments = 0;
        let cached_rect = prepare_node_geometry_impl(
            "frame",
            camera,
            (&doc, &fonts, guard, true),
            &mut cached_paths,
            &mut cached_strokes,
            &mut cached_prepared,
            &mut cached_segments,
            false,
        )
        .unwrap();
        assert!(Arc::ptr_eq(&cached_paths["frame"], &cached));
        assert_eq!(cached_segments, fresh_segments);
        assert_eq!(cached_rect, fresh_rect);
        let actual = &cached_prepared["frame"];
        let expected = &fresh["frame"];
        assert_eq!(actual.bounds, expected.bounds);
        assert_eq!(actual.matrix, expected.matrix);
        assert_eq!(actual.halo, expected.halo);
        assert_eq!(actual.segments, expected.segments);
        assert_eq!(actual.fill_program_bounds, expected.fill_program_bounds);
        assert_eq!(actual.stroke_program_bounds, expected.stroke_program_bounds);
        assert_eq!(
            serde_json::to_vec(&actual.fill_bounds).unwrap(),
            serde_json::to_vec(&expected.fill_bounds).unwrap()
        );
        assert_eq!(
            serde_json::to_vec(&*actual.fill).unwrap(),
            serde_json::to_vec(&*expected.fill).unwrap()
        );
        assert_eq!(actual.strokes.len(), expected.strokes.len());
        for (a, b) in actual.strokes.iter().zip(&expected.strokes) {
            assert_eq!(
                serde_json::to_vec(&**a).unwrap(),
                serde_json::to_vec(&**b).unwrap()
            );
        }

        let far = Arc::new(crate::path::LocalPaths::Uniform(
            crate::path::Path::polygon(
                &[
                    crate::math::Point::new(1000., 1000.),
                    crate::math::Point::new(1010., 1000.),
                    crate::math::Point::new(1010., 1010.),
                    crate::math::Point::new(1000., 1010.),
                ],
                true,
            ),
        ));
        let mut far_paths = HashMap::from([("frame".to_owned(), Arc::clone(&far))]);
        let mut far_strokes = Default::default();
        let mut far_prepared = HashMap::new();
        let mut far_segments = 0;
        let far_rect = prepare_node_geometry_impl(
            "frame",
            camera,
            (&doc, &fonts, guard, true),
            &mut far_paths,
            &mut far_strokes,
            &mut far_prepared,
            &mut far_segments,
            false,
        )
        .unwrap();
        assert_eq!(far_rect, Rect::default());
        assert!(Arc::ptr_eq(&far_paths["frame"], &far));
        assert_eq!(far_paths.len(), 1);
        assert!(far_prepared["frame"].fill.is_empty());
        assert!(far_prepared["frame"].bounds.empty());

        let vector_doc: Document = serde_json::from_value(json!({
            "schemaVersion": 16,
            "id": "d-neutral-vector",
            "name": "neutral vector",
            "pages": [{"id": "p", "name": "p", "children": ["vector_frame"], "background": "#ffffff"}],
            "nodes": {
                "vector_frame": {
                    "id": "vector_frame",
                    "kind": "frame",
                    "width": 80.,
                    "height": 60.,
                    "clip": true,
                    "fills": [{"kind": "solid", "color": "#123456"}],
                    "vectorGeometry": {
                        "fillRule": "nonzero",
                        "fill": [
                            {"move": [5000., 5000.]},
                            {"line": [5010., 5000.]},
                            {"line": [5010., 5010.]},
                            {"line": [5000., 5010.]},
                            "close"
                        ]
                    }
                }
            }
        }))
        .unwrap();
        let mut absent_paths = HashMap::new();
        let mut absent_strokes = Default::default();
        let mut absent_prepared = HashMap::new();
        let mut absent_segments = 0;
        let absent_rect = prepare_node_geometry_impl(
            "vector_frame",
            camera,
            (&vector_doc, &fonts, guard, true),
            &mut absent_paths,
            &mut absent_strokes,
            &mut absent_prepared,
            &mut absent_segments,
            false,
        )
        .unwrap();
        assert_eq!(absent_rect, Rect::default());
        assert!(absent_paths.is_empty());
        assert!(absent_prepared["vector_frame"].fill.is_empty());
        assert!(absent_prepared["vector_frame"].bounds.empty());
    }
}
