//! Shared immutable device geometry; compilation owns cache mutation, renderers
//! consume the prepared paths/bounds without borrowing fonts or document caches.
use crate::{
    font::Fonts,
    math::{Point, Rect, Transform},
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
/// Conservative device control hull of a path pair from cached local hulls.
/// Transforming the four corners encloses every transformed control point
/// under monotonic finite affine arithmetic. `None` falls back to the exact
/// command walk; a `Some` bound is only an early-reject proof, never paint
/// geometry or a pixel-support certificate.
fn pair_cached_hull_bounds(
    fill: &crate::path::Path,
    stroke: &crate::path::Path,
    matrix: Transform,
) -> Option<Rect> {
    let mut hull: Option<[f64; 4]> = None;
    let mut merge = |path: &crate::path::Path| -> Option<()> {
        if path.commands.is_empty() {
            return Some(());
        }
        let h = path.local_control_hull()?;
        if let Some(b) = &mut hull {
            b[0] = b[0].min(h[0]);
            b[1] = b[1].min(h[1]);
            b[2] = b[2].max(h[2]);
            b[3] = b[3].max(h[3]);
        } else {
            hull = Some(h);
        }
        Some(())
    };
    merge(fill)?;
    if !std::ptr::eq(fill, stroke) {
        merge(stroke)?;
    }
    let Some([x0, y0, x1, y1]) = hull else {
        return Some(Rect::default());
    };
    let pts = [
        Point::new(x0, y0),
        Point::new(x1, y0),
        Point::new(x0, y1),
        Point::new(x1, y1),
    ]
    .map(|p| matrix.point(p));
    if pts
        .iter()
        .any(|p| !p.finite() || p.x.abs() > 536_870_910. || p.y.abs() > 536_870_910.)
    {
        return None;
    }
    Some(Rect::from_points(pts.into_iter()))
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
#[inline]
fn empty_contours() -> Arc<Vec<Contour>> {
    static EMPTY: std::sync::OnceLock<Arc<Vec<Contour>>> = std::sync::OnceLock::new();
    Arc::clone(EMPTY.get_or_init(|| Arc::new(Vec::new())))
}

impl Prepared {
    pub(crate) fn culled(matrix: Transform, fill: Arc<Vec<Contour>>) -> Self {
        Self::without_geometry(matrix, false, fill)
    }

    /// No geometry is shaped for this node. Only its pose, the given fill and
    /// the subtree cullability observed so far are kept.
    fn without_geometry(
        matrix: Transform,
        subtree_cullable: bool,
        fill: Arc<Vec<Contour>>,
    ) -> Self {
        Self {
            support_culled: false,
            subtree_cullable,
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
    prepare_node_geometry_supported::<false, false>(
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
    prepare_node_geometry_supported::<false, false>(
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
    prepare_node_geometry_supported::<false, false>(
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
/// Per-tile geometry preparation: skips inserting `support_culled` placeholder
/// entries for offscreen nodes and queries per-container child BVHs when
/// available, eliminating O(N_roots × N_tiles) String/HashMap churn.
pub(crate) fn prepare_node_geometry_tile(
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
    prepare_node_geometry_supported::<false, true>(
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
    prepare_node_geometry_supported::<true, false>(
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
fn prepare_node_geometry_supported<const FRAME: bool, const SKIP_CULLED: bool>(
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
        if !SKIP_CULLED {
            prepared.insert(id.to_owned(), culled.clone());
        }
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
                    fill: empty_contours(),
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
        if !SKIP_CULLED {
            prepared.insert(
                id.to_owned(),
                Prepared {
                    support_culled: true,
                    subtree_cullable: own_cullable,
                    leaf_guard_bounds: None,
                    fill_bounds: None,
                    matrix,
                    fill: empty_contours(),
                    fill_program_bounds: Rect::default(),
                    strokes: Vec::new(),
                    open_strokes: Vec::new(),
                    stroke_program_bounds: Vec::new(),
                    bounds: Rect::default(),
                    halo: 0,
                    segments: 0,
                },
            );
        }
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
                            fill: empty_contours(),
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
                            Prepared::without_geometry(matrix, own_cullable, empty_contours()),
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
                Prepared::without_geometry(matrix, own_cullable, empty_contours()),
            );
            return Ok(Rect::default());
        }
    }
    let is_group_backdrop =
        n.kind == "group" && n.boolean_operation.is_none() && n.backdrop_effect().is_some();
    if is_group_backdrop || !paths.contains_key(id) {
        let p = if let Some(local) = neutral_local_paths {
            local
        } else if n.kind == "text" {
            crate::path::LocalPaths::Text(fonts.node_path_shared(n)?)
        } else if is_group_backdrop {
            crate::curve_boolean::group_backdrop_silhouette(doc, fonts, n)?
        } else {
            n.local_paths()?
        };
        paths.insert(id.to_owned(), Arc::new(p));
    }
    let (fill_path, stroke_path) = paths[id].pair();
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
    let cull_leaf = |conservative: Rect,
                     cache: &mut Option<&mut crate::cpu_frame_plan::FrameGeometry>|
     -> Prepared {
        let support_bounds = conservative.expand(padding);
        let leaf_guard_bounds = (!conservative.empty()
            && conservative.x.abs() < 536_000_000
            && conservative.y.abs() < 536_000_000
            && i64::from(conservative.w) < 536_000_000
            && i64::from(conservative.h) < 536_000_000)
            .then_some(support_bounds);
        if FRAME && let Some(cache) = cache.as_deref_mut() {
            cache.cull(n, matrix, support_bounds);
        }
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
        }
    };
    if n.children.is_empty()
        && let Some(bounds) = pair_cached_hull_bounds(fill_path, stroke_path, matrix)
        && bounds.expand(padding).intersect(guard).empty()
    {
        prepared.insert(id.to_owned(), cull_leaf(bounds, &mut reuse));
        return Ok(Rect::default());
    }
    let conservative = pair_control_bounds(fill_path, stroke_path, matrix);
    let support_bounds = if n.children.is_empty() {
        conservative.expand(padding)
    } else {
        Rect::default()
    };
    if n.children.is_empty() && support_bounds.intersect(guard).empty() {
        prepared.insert(id.to_owned(), cull_leaf(conservative, &mut reuse));
        return Ok(Rect::default());
    }
    let leaf_guard_bounds = (n.children.is_empty()
        && !conservative.empty()
        && conservative.x.abs() < 536_000_000
        && conservative.y.abs() < 536_000_000
        && i64::from(conservative.w) < 536_000_000
        && i64::from(conservative.h) < 536_000_000)
        .then_some(support_bounds);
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
                strokes.push(empty_contours());
                if !open_strokes.is_empty() {
                    open_strokes.push(empty_contours());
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
                let outline: Vec<Contour> = local
                    .iter()
                    .map(|c| Contour {
                        closed: c.closed,
                        points: c.points.iter().map(|&p| matrix.point(p)).collect(),
                    })
                    .collect();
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
                open_strokes.resize_with(strokes.len(), empty_contours);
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
    let children = n.render_children();
    let visible_children = if SKIP_CULLED && let Some((index, root_camera)) = support {
        index.visible_child_indices(id, children, root_camera, guard)?
    } else {
        None
    };
    if let Some(indices) = visible_children.as_deref() {
        for &index in indices {
            let child = &children[index];
            child_bounds =
                child_bounds.union(prepare_node_geometry_supported::<FRAME, SKIP_CULLED>(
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
    } else {
        for child in children {
            child_bounds =
                child_bounds.union(prepare_node_geometry_supported::<FRAME, SKIP_CULLED>(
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
    let child_max_halo = if let Some(indices) = visible_children.as_deref()
        && std::ptr::eq(n.children.as_ptr(), children.as_ptr())
        && n.children.len() == children.len()
    {
        indices
            .iter()
            .filter_map(|&index| prepared.get(&children[index]))
            .map(|p| p.halo)
            .max()
            .unwrap_or(0)
    } else {
        n.children
            .iter()
            .filter_map(|id| prepared.get(id))
            .map(|p| p.halo)
            .max()
            .unwrap_or(0)
    };
    let halo = halo.saturating_add(child_max_halo);
    // This is geometry metadata, not a surface allocation. Actual CPU/GPU
    // admission happens after regional dependency clipping.
    if halo > 16_000_000 {
        return Err("Nested effect expansion exceeds device coordinate budget".into());
    }
    let subtree_cullable = own_cullable
        && match visible_children.as_deref() {
            Some(indices) if indices.len() < children.len() => false,
            Some(indices) => indices.iter().all(|&index| {
                let cid = &children[index];
                !doc.nodes[cid].visible || prepared.get(cid).is_some_and(|p| p.subtree_cullable)
            }),
            None => children.iter().all(|cid| {
                !doc.nodes[cid].visible || prepared.get(cid).is_some_and(|p| p.subtree_cullable)
            }),
        };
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
mod hull_tests {
    use super::*;
    use crate::math::Point;
    use crate::path::{Command, Path, SmoothCorner};

    #[test]
    fn cached_local_hull_encloses_exact_control_bounds_for_affine_matrices() {
        let fill = Path {
            commands: vec![
                Command::Move(Point::new(1.25, -3.5)),
                Command::Line(Point::new(18., 2.)),
                Command::Cubic(
                    Point::new(30., 12.),
                    Point::new(-4., 22.),
                    Point::new(9., 31.),
                ),
                Command::Arc {
                    center: Point::new(12., 9.),
                    radius: Point::new(7., 5.),
                    start: 0.2,
                    sweep: 2.4,
                },
                Command::SmoothCorner(SmoothCorner {
                    center: Point::new(5., 4.),
                    radius: 3.,
                    power: 3.,
                    quadrant: 1,
                }),
                Command::Close,
            ],
            ..Path::default()
        };
        let stroke = Path {
            commands: vec![
                Command::Move(Point::new(-6., 7.)),
                Command::Line(Point::new(40., 13.)),
            ],
            ..Path::default()
        };
        let hull = fill.local_control_hull().expect("finite local hull");
        assert_eq!(fill.local_control_hull(), Some(hull), "lazy hull is cached");
        let clone = fill.clone();
        assert_eq!(fill, clone);
        let _ = clone.local_control_hull();
        assert_eq!(fill, clone, "derived hull never affects path equality");
        for matrix in [
            Transform::default(),
            Transform([0., 1., -1., 0., 17.25, -9.5]),
            Transform([1.75, 0.5, -0.375, 2.25, 0.125, 0.875]),
            Transform([-2., 0.25, 0.75, -1.5, -120.375, 64.625]),
        ] {
            let cached = pair_cached_hull_bounds(&fill, &stroke, matrix).unwrap();
            let exact = pair_control_bounds(&fill, &stroke, matrix);
            assert_eq!(cached.intersect(exact), exact);
        }
    }
}

#[cfg(test)]
mod early_support_tests;
