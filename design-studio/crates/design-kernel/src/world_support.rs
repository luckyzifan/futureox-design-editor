//! Revision-owned, camera-independent support for ordinary foreground islands.
//! Unknown optical/mask/brush subtrees retain ordinary traversal. These bounds
//! only reject work; device geometry and every pixel still use the old compiler.
use crate::{
    font::Fonts,
    math::{Point, Rect, Transform},
    path::{Command, Path},
    scene::{Document, Node},
};
mod columns;
use columns::WorldEntries;

mod root_index;
pub(crate) use root_index::RootIndex;

const LIMIT: usize = 64 * 1024 * 1024;
pub(crate) const DEFAULT_SPATIAL_BUDGET: usize = LIMIT;
#[derive(Clone, Copy, Debug)]
enum Bounds {
    Unknown,
    Empty,
    Box([f64; 4]),
}
impl Bounds {
    fn union(self, other: Self) -> Self {
        match (self, other) {
            (Self::Unknown, _) | (_, Self::Unknown) => Self::Unknown,
            (Self::Empty, b) | (b, Self::Empty) => b,
            (Self::Box(a), Self::Box(b)) => Self::Box([
                a[0].min(b[0]),
                a[1].min(b[1]),
                a[2].max(b[2]),
                a[3].max(b[3]),
            ]),
        }
    }
}
#[derive(Clone, Copy, Debug)]
struct Entry {
    bounds: Bounds,
    magnitude: [f64; 2],
    linear: f64,
    translation: f64,
    depth: u32,
    max_depth: u32,
    own_halo: f64,
    path_halo: f64,
    own_fixed: u32,
    fixed_path: u32,
}
#[derive(Clone, Copy, Default)]
struct ProjectionProof {
    magnitude: [f64; 2],
    linear: f64,
    translation: f64,
    depth: u32,
    max_depth: u32,
    path_halo: f64,
    fixed_path: u32,
}
#[cfg(all(not(target_arch = "wasm32"), feature = "mapped-source-snapshot"))]
impl From<&Entry> for ProjectionProof {
    fn from(e: &Entry) -> Self {
        Self {
            magnitude: e.magnitude,
            linear: e.linear,
            translation: e.translation,
            depth: e.depth,
            max_depth: e.max_depth,
            path_halo: e.path_halo,
            fixed_path: e.fixed_path,
        }
    }
}
impl ProjectionProof {
    #[inline]
    fn project(&self, bounds: Bounds, camera: Transform) -> Bounds {
        let m = camera.0;
        if m[1] != 0.
            || m[2] != 0.
            || m[0] != m[3]
            || !(0.001..=crate::renderer::MAX_CANVAS_SAMPLE_SCALE).contains(&m[0])
            || !m[4].is_finite()
            || !m[5].is_finite()
        {
            return Bounds::Unknown;
        }
        let roundoff = gamma(self.max_depth);
        let transform = mul(
            add(mul(m[0], self.translation), m[4].abs().max(m[5].abs())),
            1. + roundoff,
        )
        .max(mul(mul(m[0], self.linear), 1. + roundoff));
        if !transform.is_finite() || transform > 1e12 {
            return Bounds::Unknown;
        }
        if mul(m[0], self.path_halo) > 16_000_000. || self.fixed_path > 16_000_000 {
            return Bounds::Unknown;
        }
        let Bounds::Box(b) = bounds else {
            return bounds;
        };
        let padding = 4. * f64::from(self.max_depth.saturating_sub(self.depth) + 1)
            + 1.
            + f64::from(self.fixed_path);
        let ex = add(
            mul(roundoff, add(mul(m[0], self.magnitude[0]), m[4].abs())),
            padding,
        );
        let ey = add(
            mul(roundoff, add(mul(m[0], self.magnitude[1]), m[5].abs())),
            padding,
        );
        let x0 = (m[0] * b[0] + m[4] - ex).next_down();
        let x1 = (m[0] * b[2] + m[4] + ex).next_up();
        let y0 = (m[0] * b[1] + m[5] - ey).next_down();
        let y1 = (m[0] * b[3] + m[5] + ey).next_up();
        Bounds::Box([x0, y0, x1, y1])
    }
}
#[cfg(all(not(target_arch = "wasm32"), feature = "mapped-source-snapshot"))]
#[inline]
fn projected_entry(entry: &Entry, camera: Transform) -> Bounds {
    ProjectionProof::from(entry).project(entry.bounds, camera)
}
fn outside(bounds: Bounds, guard: Rect) -> bool {
    match bounds {
        Bounds::Empty => true,
        Bounds::Unknown => false,
        Bounds::Box(b) => {
            b[2] < f64::from(guard.x)
                || b[3] < f64::from(guard.y)
                || b[0] > f64::from(guard.x) + f64::from(guard.w)
                || b[1] > f64::from(guard.y) + f64::from(guard.h)
        }
    }
}
fn add(a: f64, b: f64) -> f64 {
    if a == 0. {
        b
    } else if b == 0. {
        a
    } else {
        (a + b).next_up()
    }
}
fn mul(a: f64, b: f64) -> f64 {
    if a == 0. || b == 0. {
        0.
    } else {
        (a * b).next_up()
    }
}
fn absolute_concat(a: Transform, b: Transform) -> Transform {
    let a = a.0;
    let b = b.0.map(f64::abs);
    Transform([
        add(mul(a[0], b[0]), mul(a[2], b[1])),
        add(mul(a[1], b[0]), mul(a[3], b[1])),
        add(mul(a[0], b[2]), mul(a[2], b[3])),
        add(mul(a[1], b[2]), mul(a[3], b[3])),
        add(add(mul(a[0], b[4]), mul(a[2], b[5])), a[4]),
        add(add(mul(a[1], b[4]), mul(a[3], b[5])), a[5]),
    ])
}
fn gamma(depth: u32) -> f64 {
    // More than four times the operations on any affine-composition path.
    // EPSILON is twice the binary64 unit roundoff. The directed positive
    // magnitude chain also encloses reassociation/cancellation amplification.
    let error = (f64::from(depth) + 2.) * 16. * f64::EPSILON;
    (error / (1. - error)).next_up()
}
fn path_bounds(path: &Path) -> Bounds {
    let mut bound: Option<[f64; 4]> = None;
    let mut push = |p: Point| {
        if !p.finite() || p.x.abs() > 1e8 || p.y.abs() > 1e8 {
            return false;
        }
        if let Some(b) = &mut bound {
            b[0] = b[0].min(p.x);
            b[1] = b[1].min(p.y);
            b[2] = b[2].max(p.x);
            b[3] = b[3].max(p.y)
        } else {
            bound = Some([p.x, p.y, p.x, p.y])
        }
        true
    };
    for c in &path.commands {
        let points = match *c {
            Command::Move(p) | Command::Line(p) => [Some(p), None, None, None],
            Command::Quad(a, b) => [Some(a), Some(b), None, None],
            Command::Cubic(a, b, c) => [Some(a), Some(b), Some(c), None],
            Command::Arc {
                center: c,
                radius: r,
                ..
            } => [
                Some(c - r),
                Some(c + r),
                Some(Point::new(c.x - r.x, c.y + r.y)),
                Some(Point::new(c.x + r.x, c.y - r.y)),
            ],
            Command::SmoothCorner(c) => {
                let r = Point::new(c.radius, c.radius);
                [
                    Some(c.center - r),
                    Some(c.center + r),
                    Some(Point::new(c.center.x - r.x, c.center.y + r.y)),
                    Some(Point::new(c.center.x + r.x, c.center.y - r.y)),
                ]
            }
            Command::Close => continue,
        };
        for p in points.into_iter().flatten() {
            if !push(p) {
                return Bounds::Unknown;
            }
        }
    }
    bound.map_or(Bounds::Empty, Bounds::Box)
}
/// Conservative local bounding superset for plain horizontal text nodes,
/// avoiding eager HarfBuzz shaping and Bezier outline extraction for offscreen
/// text during `WorldSupport::build`. Returns `None` for curved/vertical/exotic
/// text so those fall back to exact shaped path bounds.
fn conservative_text_local_bounds(n: &Node) -> Option<Bounds> {
    if n.text.is_empty() {
        return Some(Bounds::Empty);
    }
    if n.text_path.is_some() {
        return None;
    }
    if !n.width.is_finite()
        || !n.height.is_finite()
        || n.width < 0.0
        || n.height < 0.0
        || n.width > 1e7
        || n.height > 1e7
    {
        return None;
    }
    let style = n.text_style.as_deref();
    if let Some(s) = style
        && !s.writing_mode.is_empty()
        && s.writing_mode != "horizontal"
    {
        return None;
    }
    let mut max_fs = n.font_size;
    let mut max_ls = style.map_or(0.0, |s| s.letter_spacing.abs());
    let mut max_lh = style.map_or(0.0, |s| {
        s.line_height_pixels
            .unwrap_or(s.line_height * max_fs.max(1.0))
            .abs()
    });
    let mut para_sp = style.map_or(0.0, |s| {
        s.paragraph_spacing
            .abs()
            .max(s.list_spacing.unwrap_or(0.0).abs())
    });
    let mut indent = style.map_or(0.0, |s| s.paragraph_indent.abs());
    let mut any_list = style.is_some_and(|s| !s.list.is_empty());
    let mut align_start = style.is_none_or(|s| matches!(s.align.as_str(), "" | "start" | "left"));
    for run in n.text_runs.iter() {
        if let Some(fs) = run.font_size {
            if !fs.is_finite() || fs <= 0.0 {
                return None;
            }
            max_fs = max_fs.max(fs);
        }
        if let Some(ls) = run.letter_spacing {
            if !ls.is_finite() {
                return None;
            }
            max_ls = max_ls.max(ls.abs());
        }
        if let Some(lh) = run.line_height {
            if !lh.is_finite() {
                return None;
            }
            max_lh = max_lh.max(lh.abs() * max_fs);
        }
        if let Some(para) = &run.paragraph {
            if !para.minimum_line_height.is_finite()
                || !para.maximum_line_height.is_finite()
                || !para.spacing.is_finite()
                || !para.indent.is_finite()
            {
                return None;
            }
            max_lh = max_lh
                .max(para.minimum_line_height.abs())
                .max(para.maximum_line_height.abs());
            para_sp = para_sp.max(para.spacing.abs());
            indent = indent.max(para.indent.abs());
            if !para.list.is_empty() {
                any_list = true;
            }
            if !matches!(para.align.as_str(), "" | "start" | "left") {
                align_start = false;
            }
        }
    }
    if !max_fs.is_finite()
        || max_fs <= 0.0
        || max_fs > 1e5
        || !max_ls.is_finite()
        || !max_lh.is_finite()
        || !para_sp.is_finite()
        || !indent.is_finite()
    {
        return None;
    }
    let char_count = n.text.chars().count();
    if char_count > 4096 {
        return None;
    }
    let newline_count = n.text.bytes().filter(|&b| b == b'\n').count() + 1;
    let stroke_pad = n
        .strokes
        .iter()
        .filter(|s| s.visible && s.width.is_finite())
        .map(|s| s.width.abs() * 2.0)
        .fold(0.0_f64, f64::max);
    let list_pad = if any_list { 8.0 * max_fs } else { 0.0 };
    let glyph_pad = 3.0 * max_fs + stroke_pad + indent + list_pad;
    // Account for possible textCase expansion (e.g., ß -> SS, up to 3x glyphs) and
    // wide glyph advances (CJK / emoji / wide uppercase).
    let max_w = n
        .width
        .max((char_count as f64) * 3.0 * (2.5 * max_fs + max_ls));
    let line_step = max_lh.max(3.0 * max_fs);
    let max_h = n
        .height
        .max((char_count.max(1) as f64) * line_step + (newline_count as f64) * para_sp);
    let valign_top = style.is_none_or(|s| matches!(s.vertical_align.as_str(), "" | "top"));
    let min_x = if align_start {
        -glyph_pad
    } else {
        -max_w - glyph_pad
    };
    let min_y = if valign_top {
        -glyph_pad
    } else {
        -max_h - glyph_pad
    };
    let max_x = max_w + glyph_pad;
    let max_y = max_h + glyph_pad;
    let b = [min_x, min_y, max_x, max_y];
    if b.iter().all(|v| v.is_finite() && v.abs() <= 1e8) {
        Some(Bounds::Box(b))
    } else {
        None
    }
}

fn local_bounds(n: &Node, fonts: &Fonts, output_only: bool) -> Bounds {
    // A mask/background blur cannot expand output beyond the union of its
    // geometry and descendants. This mode proves output only; a separate
    // demand planner MUST supply painter/backdrop inputs. Ordinary geometry
    // culling keeps its existing, stricter semantics.
    if (n.mask && !output_only)
        || n.spatial.is_some()
        || n.effects.iter().any(|e| {
            e.visible
                && (!(matches!(
                    e.kind.as_str(),
                    "blur" | "shadow" | "inner-shadow" | "gaussian-blur" | "motion-blur"
                ) || output_only
                    && matches!(e.kind.as_str(), "background-blur" | "color-controls"))
                    || e.gradient_blur.is_some()
                    || e.glass.is_some()
                    || e.texture.is_some())
        })
        || n.vector_brush.is_some()
        || n.dynamic_stroke.is_some()
        || n.path_offset != 0.
    {
        return Bounds::Unknown;
    }
    if n.kind == "text" {
        if let Some(bounds) = conservative_text_local_bounds(n) {
            return bounds;
        }
        return fonts
            .node_path_shared(n)
            .map_or(Bounds::Unknown, |p| path_bounds(&p));
    }
    if let Some(p) = &n.derived_path {
        return path_bounds(p);
    }
    if let Some(r) = crate::geometry_support::leaf_control_bounds(n, Transform::default()) {
        let b = [
            f64::from(r.x),
            f64::from(r.y),
            f64::from(r.right()),
            f64::from(r.bottom()),
        ];
        return if b.iter().all(|v| v.abs() <= 1e8) {
            Bounds::Box(b)
        } else {
            Bounds::Unknown
        };
    }
    // Plain empty containers do not need a pair of allocated paths.
    if n.kind == "group" && n.network.is_none() && n.vector_geometry.is_none() {
        return Bounds::Empty;
    }
    n.paths().map_or(Bounds::Unknown, |(a, b)| {
        path_bounds(&a).union(path_bounds(&b))
    })
}
fn world_entry(
    doc: &Document,
    n: &Node,
    m: Transform,
    absolute: Transform,
    depth: u32,
    fonts: &Fonts,
    output_only: bool,
) -> Entry {
    let mut entry = Entry {
        bounds: Bounds::Unknown,
        magnitude: [0.; 2],
        linear: absolute.0[..4].iter().copied().fold(0., f64::max),
        translation: absolute.0[4].max(absolute.0[5]),
        depth,
        max_depth: depth,
        own_halo: 0.,
        path_halo: 0.,
        own_fixed: 0,
        fixed_path: 0,
    };
    if depth > 4096
        || m.0
            .iter()
            .chain(absolute.0.iter())
            .any(|v| !v.is_finite() || v.abs() > 1e12)
    {
        return entry;
    }
    let a = absolute.0;
    let frobenius = add(
        add(mul(a[0], a[0]), mul(a[1], a[1])),
        add(mul(a[2], a[2]), mul(a[3], a[3])),
    )
    .sqrt()
    .next_up();
    // Preparation clamps tiny device scales to 1e-6. A world floor of 1e-3
    // encloses that clamp for every admitted camera scale >= 1e-3.
    let scale = mul(frobenius, 1. + gamma(depth)).max(0.001);
    // Same conservative stroke support as the existing leaf preparation guard.
    let stroke = n
        .strokes
        .iter()
        .filter(|s| s.visible)
        .map(|s| crate::individual_stroke::node_max_stroke_width(n, s))
        .fold(0., f64::max);
    // Init 4, and allowance_scale returns 4 unless a miter is sharper, so the
    // common path stays mul(mul(width, 4), scale).
    let allowance = n
        .strokes
        .iter()
        .filter(|s| s.visible)
        .map(crate::stroke::allowance_scale)
        .fold(4., f64::max);
    entry.own_halo = add(
        crate::spatial_blur::world_read_outset(doc, n, m, scale).next_up(),
        mul(mul(stroke, allowance), scale),
    );
    // Gaussian/motion support has two device-pixel neighbours per active
    // operator. Keep them separately: multiplying a world bound by a small
    // camera scale must never shrink that fixed device support.
    let fixed = n
        .effects
        .iter()
        .filter(|e| {
            e.visible && e.radius > 0. && matches!(e.kind.as_str(), "gaussian-blur" | "motion-blur")
        })
        .count();
    let Some(fixed) = u32::try_from(fixed).ok().and_then(|n| n.checked_mul(2)) else {
        return entry;
    };
    entry.own_fixed = fixed;
    entry.fixed_path = fixed;
    entry.path_halo = entry.own_halo;
    if !entry.own_halo.is_finite() {
        return entry;
    }
    entry.bounds = match local_bounds(n, fonts, output_only) {
        Bounds::Box(b) => {
            let x = b[0].abs().max(b[2].abs());
            let y = b[1].abs().max(b[3].abs());
            let a = absolute.0;
            entry.magnitude = [
                add(add(mul(a[0], x), mul(a[2], y)), a[4]),
                add(add(mul(a[1], x), mul(a[3], y)), a[5]),
            ];
            let mut r = [
                f64::INFINITY,
                f64::INFINITY,
                f64::NEG_INFINITY,
                f64::NEG_INFINITY,
            ];
            for p in [
                Point::new(b[0], b[1]),
                Point::new(b[0], b[3]),
                Point::new(b[2], b[1]),
                Point::new(b[2], b[3]),
            ] {
                let p = m.point(p);
                r[0] = r[0].min(p.x);
                r[1] = r[1].min(p.y);
                r[2] = r[2].max(p.x);
                r[3] = r[3].max(p.y);
            }
            let ex = mul(gamma(depth), entry.magnitude[0]);
            let ey = mul(gamma(depth), entry.magnitude[1]);
            r = [
                (r[0] - ex).next_down(),
                (r[1] - ey).next_down(),
                (r[2] + ex).next_up(),
                (r[3] + ey).next_up(),
            ];
            if r.iter().any(|v| !v.is_finite() || v.abs() > 1e12) {
                Bounds::Unknown
            } else {
                Bounds::Box(r)
            }
        }
        other => other,
    };
    entry
}
#[cfg(any(not(target_arch = "wasm32"), test))]
fn eval_subtree_output(
    doc: &Document,
    root_id: &str,
    stage_matrix: Transform,
    stage_abs: Transform,
    root_depth: u32,
    fonts: &Fonts,
    frame_limit: usize,
    cancel: &std::sync::atomic::AtomicBool,
) -> Result<Option<Entry>, String> {
    struct Frame<'a> {
        children: &'a [String],
        next_child: usize,
        matrix: Transform,
        absolute: Transform,
        depth: u32,
        entry: Entry,
        child_halo: f64,
        child_fixed: u32,
    }
    let fold_child = |parent: &mut Frame<'_>, c: Entry| {
        parent.entry.bounds = parent.entry.bounds.union(c.bounds);
        parent.entry.max_depth = parent.entry.max_depth.max(c.max_depth);
        for axis in 0..2 {
            parent.entry.magnitude[axis] = parent.entry.magnitude[axis].max(c.magnitude[axis]);
        }
        parent.entry.linear = parent.entry.linear.max(c.linear);
        parent.entry.translation = parent.entry.translation.max(c.translation);
        parent.child_halo = parent.child_halo.max(c.path_halo);
        parent.child_fixed = parent.child_fixed.max(c.fixed_path);
    };
    let finalize = |mut entry: Entry, child_halo: f64, child_fixed: u32| -> Entry {
        entry.path_halo = add(entry.own_halo, child_halo);
        entry.fixed_path = entry.own_fixed.saturating_add(child_fixed);
        if let Bounds::Box(b) = entry.bounds {
            let h = entry.own_halo;
            entry.bounds = Bounds::Box([
                (b[0] - h).next_down(),
                (b[1] - h).next_down(),
                (b[2] + h).next_up(),
                (b[3] + h).next_up(),
            ]);
            entry.magnitude[0] = add(entry.magnitude[0], h);
            entry.magnitude[1] = add(entry.magnitude[1], h);
        }
        entry
    };
    let make_entry = |n: &Node, m: Transform, abs: Transform, depth: u32| -> Entry {
        if n.visible {
            world_entry(doc, n, m, abs, depth, fonts, true)
        } else {
            Entry {
                bounds: Bounds::Empty,
                magnitude: [0.; 2],
                linear: 0.,
                translation: 0.,
                depth,
                max_depth: depth,
                own_halo: 0.,
                path_halo: 0.,
                own_fixed: 0,
                fixed_path: 0,
            }
        }
    };
    let root = &doc.nodes[root_id];
    let root_m = stage_matrix.concat(root.transform);
    let root_abs = absolute_concat(stage_abs, root.transform);
    let root_entry = make_entry(root, root_m, root_abs, root_depth);
    if !root.visible {
        return Ok(Some(root_entry));
    }
    let frame_bytes = std::mem::size_of::<Frame<'_>>();
    if frame_bytes > frame_limit {
        return Ok(None);
    }
    let mut stack = vec![Frame {
        children: root.render_children(),
        next_child: 0,
        matrix: root_m,
        absolute: root_abs,
        depth: root_depth,
        entry: root_entry,
        child_halo: 0.,
        child_fixed: 0,
    }];
    while let Some(top) = stack.last_mut() {
        crate::render_cancellation::checkpoint()?;
        if cancel.load(std::sync::atomic::Ordering::Acquire) {
            return Err("Scene support publication cancelled".into());
        }
        if top.next_child < top.children.len() {
            let child_id = top.children[top.next_child].as_str();
            top.next_child += 1;
            let child = &doc.nodes[child_id];
            let m = top.matrix.concat(child.transform);
            let abs = absolute_concat(top.absolute, child.transform);
            let depth = top.depth.saturating_add(1);
            let entry = make_entry(child, m, abs, depth);
            if !child.visible {
                fold_child(top, entry);
            } else {
                let children = child.render_children();
                if children.is_empty() {
                    fold_child(top, finalize(entry, 0., 0));
                } else {
                    if (stack.len() + 1).saturating_mul(frame_bytes) > frame_limit {
                        return Ok(None);
                    }
                    stack.push(Frame {
                        children,
                        next_child: 0,
                        matrix: m,
                        absolute: abs,
                        depth,
                        entry,
                        child_halo: 0.,
                        child_fixed: 0,
                    });
                }
            }
        } else {
            let done = stack.pop().unwrap();
            let finished = finalize(done.entry, done.child_halo, done.child_fixed);
            if let Some(parent) = stack.last_mut() {
                fold_child(parent, finished);
            } else {
                return Ok(Some(finished));
            }
        }
    }
    unreachable!("non-empty stack must return via root pop")
}
pub(crate) struct WorldSupport {
    entries: WorldEntries,
    bytes: usize,
    root_index: Option<RootIndex>,
    child_indices: std::collections::HashMap<String, RootIndex, foldhash::quality::RandomState>,
    root_index_retired: std::sync::atomic::AtomicBool,
}
impl WorldSupport {
    pub(crate) fn retire_root_index(&self) {
        self.root_index_retired
            .store(true, std::sync::atomic::Ordering::Release);
    }
    /// Validated leaf transforms change only their own support and ancestor
    /// unions. Remove those optional culling certificates; unchanged siblings
    /// keep their exact original bounds. Missing entries use ordinary geometry
    /// preparation, never the old position. No replacement cache is allocated.
    pub(crate) fn invalidate_leaf_transforms<'a>(
        &mut self,
        ids: impl Iterator<Item = &'a String>,
        parents: &impl crate::render_index::ParentLookup,
    ) {
        self.retire_root_index();
        for id in ids {
            self.entries.retire(id);
            parents.for_each_ancestor(id, |ancestor| {
                self.entries.retire(ancestor);
            });
        }
        // Retired lanes and lookup capacity remain charged to this owner.
    }
    /// An affine pose or translation changes the entire subtree and
    /// its ancestor unions. Missing certificates take the ordinary geometry
    /// path. Borrow the descendant IDs, even for large instance placements.
    pub(crate) fn invalidate_transforms<'a>(
        &mut self,
        doc: &Document,
        ids: impl Iterator<Item = &'a String>,
        parents: &impl crate::render_index::ParentLookup,
    ) {
        self.retire_root_index();
        for id in ids {
            self.invalidate_leaf_transforms(std::iter::once(id), parents);
            if let Some(node) = doc.nodes.get(id) {
                self.invalidate_subtrees(doc, node.render_children().iter().map(String::as_str));
            }
        }
    }
    /// Walk the same render children used when building the index.
    pub(crate) fn invalidate_subtrees<'a>(
        &mut self,
        doc: &'a Document,
        roots: impl Iterator<Item = &'a str>,
    ) {
        self.retire_root_index();
        let mut pending: Vec<_> = roots.collect();
        while let Some(id) = pending.pop() {
            self.entries.retire(id);
            if let Some(node) = doc.nodes.get(id) {
                pending.extend(node.render_children().iter().map(String::as_str));
            }
        }
    }
    /// Remember a declined optional allocation for this exact revision/page.
    /// A new camera must not rebuild the same over-budget index on every tile.
    pub(crate) fn disabled() -> Self {
        Self {
            entries: WorldEntries::default(),
            bytes: 0,
            root_index: None,
            child_indices: std::collections::HashMap::default(),
            root_index_retired: std::sync::atomic::AtomicBool::new(false),
        }
    }
    pub(crate) fn reusable_for_spatial_queries(&self) -> bool {
        self.has_certificates()
            && !self
                .root_index_retired
                .load(std::sync::atomic::Ordering::Acquire)
    }
    pub(crate) fn has_certificates(&self) -> bool {
        !self.entries.is_empty()
    }
    pub(crate) fn build(
        doc: &Document,
        roots: &[String],
        fonts: &Fonts,
        budget: usize,
    ) -> Result<Option<Self>, String> {
        Self::build_mode(doc, roots, fonts, budget, false)
    }
    #[cfg(test)]
    pub(crate) fn build_output(
        doc: &Document,
        roots: &[String],
        fonts: &Fonts,
        budget: usize,
    ) -> Result<Option<Self>, String> {
        Self::build_mode(doc, roots, fonts, budget, true)
    }
    /// Compute output support strictly for the immediate children of `stage`
    /// without retaining a transient map of every descendant. Each root entry
    /// is bit-identical to `build_output(doc, &[stage], ...)` followed by
    /// `retain_roots(roots)`.
    #[cfg(any(not(target_arch = "wasm32"), test))]
    pub(crate) fn build_output_roots(
        doc: &crate::renderer::SharedDocument,
        stage: &str,
        roots: &[String],
        fonts: &Fonts,
        budget: usize,
        cancel: &std::sync::atomic::AtomicBool,
    ) -> Result<Option<Self>, String> {
        let limit = LIMIT.min(budget);
        let stage_node = doc.nodes.get(stage).ok_or("Missing source stage")?;
        let root_keys: usize = roots.iter().map(String::len).sum();
        let scratch = roots
            .len()
            .saturating_mul(std::mem::size_of::<Option<Entry>>());
        if WorldEntries::upper_bytes(roots.len(), root_keys).saturating_add(scratch) > limit {
            return Ok(None);
        }
        if !stage_node.visible || roots.is_empty() {
            return Ok(Some(Self::disabled()));
        }
        let stage_matrix = Transform::default().concat(stage_node.transform);
        let stage_abs = absolute_concat(Transform::default(), stage_node.transform);
        let frame_limit = limit / 2;
        #[cfg(not(target_arch = "wasm32"))]
        let computed: Vec<Option<Entry>> = {
            let pool = crate::worker_pool::global();
            if roots.len() >= 8 && pool.concurrency() >= 2 {
                let total = roots.len();
                let roots_arc = std::sync::Arc::new(roots.to_vec());
                let doc_arc = doc.clone();
                let fonts_clone = fonts.clone();
                let batch_cancel = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(
                    cancel.load(std::sync::atomic::Ordering::Acquire),
                ));
                let external_cancelled =
                    std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
                let budget_exceeded =
                    std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
                let results = std::sync::Arc::new(
                    (0..total)
                        .map(|_| std::sync::OnceLock::<Entry>::new())
                        .collect::<Vec<_>>(),
                );
                let per_worker_limit = (frame_limit / pool.concurrency()).max(64 * 1024);
                let roots_ref = std::sync::Arc::clone(&roots_arc);
                let results_ref = std::sync::Arc::clone(&results);
                let budget_ref = std::sync::Arc::clone(&budget_exceeded);
                let ext_ref = std::sync::Arc::clone(&external_cancelled);
                pool.execute_indexed(
                    total,
                    std::sync::Arc::clone(&batch_cancel),
                    move |index, cancel_flag| {
                        let id = &roots_ref[index];
                        match eval_subtree_output(
                            &doc_arc,
                            id,
                            stage_matrix,
                            stage_abs,
                            1,
                            &fonts_clone,
                            per_worker_limit,
                            cancel_flag,
                        ) {
                            Ok(Some(entry)) => {
                                let _ = results_ref[index].set(entry);
                            }
                            Ok(None) => {
                                budget_ref.store(true, std::sync::atomic::Ordering::Release);
                                cancel_flag.store(true, std::sync::atomic::Ordering::Release);
                            }
                            Err(_) => {
                                ext_ref.store(true, std::sync::atomic::Ordering::Release);
                                cancel_flag.store(true, std::sync::atomic::Ordering::Release);
                            }
                        }
                    },
                )?;
                if cancel.load(std::sync::atomic::Ordering::Acquire) {
                    return Err("Scene support publication cancelled".into());
                }
                if budget_exceeded.load(std::sync::atomic::Ordering::Acquire) {
                    return Ok(None);
                }
                if external_cancelled.load(std::sync::atomic::Ordering::Acquire) {
                    return Err("PREVIEW_CANCELLED".into());
                }
                match std::sync::Arc::try_unwrap(results) {
                    Ok(slots) => slots
                        .into_iter()
                        .map(std::sync::OnceLock::into_inner)
                        .collect(),
                    Err(shared) => shared.iter().map(|slot| slot.get().copied()).collect(),
                }
            } else {
                let mut out = Vec::with_capacity(roots.len());
                for id in roots {
                    match eval_subtree_output(
                        doc,
                        id,
                        stage_matrix,
                        stage_abs,
                        1,
                        fonts,
                        frame_limit,
                        cancel,
                    )? {
                        Some(entry) => out.push(Some(entry)),
                        None => return Ok(None),
                    }
                }
                out
            }
        };
        #[cfg(target_arch = "wasm32")]
        let computed: Vec<Option<Entry>> = {
            let mut out = Vec::with_capacity(roots.len());
            for id in roots {
                match eval_subtree_output(
                    doc,
                    id,
                    stage_matrix,
                    stage_abs,
                    1,
                    fonts,
                    frame_limit,
                    cancel,
                )? {
                    Some(entry) => out.push(Some(entry)),
                    None => return Ok(None),
                }
            }
            out
        };
        let mut entries = WorldEntries::with_capacity(roots.len());
        for (id, entry) in roots.iter().zip(computed) {
            if let Some(entry) = entry {
                entries.insert(id.clone(), entry);
            }
        }
        let bytes = entries.bytes();
        if bytes > limit {
            return Ok(None);
        }
        Ok(Some(Self {
            entries,
            bytes,
            root_index: None,
            child_indices: std::collections::HashMap::default(),
            root_index_retired: std::sync::atomic::AtomicBool::new(false),
        }))
    }
    #[cfg(all(not(target_arch = "wasm32"), feature = "mapped-source-snapshot"))]
    pub(crate) fn build_source_roots(
        doc: &Document,
        stage: &str,
        roots: &[String],
        budget: usize,
        cancel: &std::sync::atomic::AtomicBool,
    ) -> Result<Option<Self>, String> {
        let stage = doc.nodes.get(stage).ok_or("Missing source stage")?;
        Self::build_context(
            doc,
            roots,
            &Fonts::new(),
            budget,
            true,
            Transform::default().concat(stage.transform),
            absolute_concat(Transform::default(), stage.transform),
            1,
            Some(cancel),
        )
    }
    #[cfg(all(not(target_arch = "wasm32"), feature = "mapped-source-snapshot"))]
    pub(crate) fn root_words(&self, id: &str) -> Option<[u64; 15]> {
        let e = self.entries.get(id)?;
        let mut words = [0; 15];
        match e.bounds {
            Bounds::Unknown => return None,
            Bounds::Empty => words[0] = 1,
            Bounds::Box(b) => {
                words[0] = 2;
                for i in 0..4 {
                    words[i + 1] = b[i].to_bits();
                }
            }
        }
        words[5] = e.magnitude[0].to_bits();
        words[6] = e.magnitude[1].to_bits();
        words[7] = e.linear.to_bits();
        words[8] = e.translation.to_bits();
        words[9] = e.depth as u64;
        words[10] = e.max_depth as u64;
        words[11] = e.own_halo.to_bits();
        words[12] = e.path_halo.to_bits();
        words[13] = e.own_fixed as u64;
        words[14] = e.fixed_path as u64;
        Some(words)
    }
    #[cfg(test)]
    pub(crate) fn retain_roots(&mut self, roots: &[String]) {
        self.retire_root_index();
        self.root_index = None;
        self.child_indices.clear();
        let mut kept = WorldEntries::with_capacity(roots.len());
        for id in roots {
            if let Some(entry) = self.entries.get(id) {
                kept.insert(id.clone(), entry);
            }
        }
        self.bytes = kept.bytes();
        self.entries = kept;
    }
    fn build_mode(
        doc: &Document,
        roots: &[String],
        fonts: &Fonts,
        budget: usize,
        output_only: bool,
    ) -> Result<Option<Self>, String> {
        Self::build_context(
            doc,
            roots,
            fonts,
            budget,
            output_only,
            Transform::default(),
            Transform::default(),
            0,
            None,
        )
    }
    fn build_context(
        doc: &Document,
        roots: &[String],
        fonts: &Fonts,
        budget: usize,
        output_only: bool,
        parent: Transform,
        absolute: Transform,
        depth: u32,
        cancel: Option<&std::sync::atomic::AtomicBool>,
    ) -> Result<Option<Self>, String> {
        let limit = LIMIT.min(budget);
        let mut entries = WorldEntries::default();
        let frame_bytes = std::mem::size_of::<(&str, Transform, Transform, u32, bool)>();
        if roots.len().saturating_mul(frame_bytes) > limit / 2 {
            return Ok(None);
        }
        let mut stack = roots
            .iter()
            .rev()
            .map(|id| (id.as_str(), parent, absolute, depth, false))
            .collect::<Vec<_>>();
        let mut large_containers: Vec<&str> = Vec::new();
        while let Some((id, parent, absolute, depth, finish)) = stack.pop() {
            crate::render_cancellation::checkpoint()?;
            if cancel.is_some_and(|c| c.load(std::sync::atomic::Ordering::Acquire)) {
                return Err("Scene support publication cancelled".into());
            }
            let n = &doc.nodes[id];
            if finish {
                let mut entry = entries.get(id).ok_or("Scene support lost a pending row")?;
                let mut child_halo = 0_f64;
                let mut child_fixed = 0;
                for child in n.render_children() {
                    if let Some(c) = entries.get(child) {
                        entry.bounds = entry.bounds.union(c.bounds);
                        entry.max_depth = entry.max_depth.max(c.max_depth);
                        for axis in 0..2 {
                            entry.magnitude[axis] = entry.magnitude[axis].max(c.magnitude[axis])
                        }
                        entry.linear = entry.linear.max(c.linear);
                        entry.translation = entry.translation.max(c.translation);
                        child_halo = child_halo.max(c.path_halo);
                        child_fixed = child_fixed.max(c.fixed_path);
                    }
                }
                entry.path_halo = add(entry.own_halo, child_halo);
                entry.fixed_path = entry.own_fixed.saturating_add(child_fixed);
                if let Bounds::Box(b) = entry.bounds {
                    let h = entry.own_halo;
                    entry.bounds = Bounds::Box([
                        (b[0] - h).next_down(),
                        (b[1] - h).next_down(),
                        (b[2] + h).next_up(),
                        (b[3] + h).next_up(),
                    ]);
                    entry.magnitude[0] = add(entry.magnitude[0], h);
                    entry.magnitude[1] = add(entry.magnitude[1], h);
                }
                if !entries.replace(id, entry) {
                    return Err("Scene support lost a pending row".into());
                }
                if !output_only && n.render_children().len() > 16 {
                    large_containers.push(id);
                }
                continue;
            }
            let matrix = parent.concat(n.transform);
            let absolute = absolute_concat(absolute, n.transform);
            let entry = if n.visible {
                world_entry(doc, n, matrix, absolute, depth, fonts, output_only)
            } else {
                Entry {
                    bounds: Bounds::Empty,
                    magnitude: [0.; 2],
                    linear: 0.,
                    translation: 0.,
                    depth,
                    max_depth: depth,
                    own_halo: 0.,
                    path_halo: 0.,
                    own_fixed: 0,
                    fixed_path: 0,
                }
            };
            let projected = entries
                .upper_after_insert(id)
                .saturating_add(stack.capacity() * frame_bytes);
            if projected > limit {
                return Ok(None);
            }
            entries.insert(id.to_owned(), entry);
            let bytes = entries.bytes();
            if bytes.saturating_add(stack.capacity() * frame_bytes) > limit {
                return Ok(None);
            }
            if !n.visible {
                continue;
            }
            if stack
                .len()
                .saturating_add(n.render_children().len() + 1)
                .saturating_mul(frame_bytes * 2)
                .saturating_add(bytes)
                > limit
            {
                return Ok(None);
            }
            stack.push((id, matrix, absolute, depth, true));
            for child in n.render_children().iter().rev() {
                stack.push((child, matrix, absolute, depth.saturating_add(1), false))
            }
        }
        let bytes = entries.bytes();
        let mut support = Self {
            entries,
            bytes,
            root_index: None,
            child_indices: std::collections::HashMap::default(),
            root_index_retired: std::sync::atomic::AtomicBool::new(false),
        };
        let check = || {
            crate::render_cancellation::checkpoint()?;
            if cancel.is_some_and(|c| c.load(std::sync::atomic::Ordering::Acquire)) {
                Err("Scene support publication cancelled".into())
            } else {
                Ok(())
            }
        };
        if !output_only && roots.len() > 8 {
            if let Some(index) = RootIndex::build(&support, roots, limit, check)? {
                let total = support.bytes.saturating_add(index.bytes());
                if total <= limit {
                    support.bytes = total;
                    support.root_index = Some(index);
                }
            }
        }
        // Index large artboards/frames (>16 direct children) within the same
        // memory budget so files with 1-8 top-level boards and tens of
        // thousands of nested layers still get O(log M) broad-phase culling.
        if !output_only && !large_containers.is_empty() {
            for container_id in large_containers {
                if support.bytes >= limit {
                    break;
                }
                let children = doc.nodes[container_id].render_children();
                if let Some(index) = RootIndex::build(&support, children, limit, check)? {
                    let overhead = index
                        .bytes()
                        .saturating_add(container_id.len())
                        .saturating_add(64);
                    let total = support.bytes.saturating_add(overhead);
                    if total <= limit {
                        support.bytes = total;
                        support.child_indices.insert(container_id.to_owned(), index);
                    }
                }
            }
        }
        Ok(Some(support))
    }

    fn query_index(
        &self,
        index: &RootIndex,
        items: &[String],
        camera: Transform,
        guard: Rect,
    ) -> Result<Option<Vec<usize>>, String> {
        if self
            .root_index_retired
            .load(std::sync::atomic::Ordering::Acquire)
        {
            return Ok(None);
        }
        if index.root_count() != items.len() {
            return Ok(None);
        }
        let m = camera.0;
        if m[1] != 0.
            || m[2] != 0.
            || m[0] != m[3]
            || !(0.001..=crate::renderer::MAX_CANVAS_SAMPLE_SCALE).contains(&m[0])
            || !m[4].is_finite()
            || !m[5].is_finite()
        {
            return Ok(None);
        }
        index
            .visible(self, camera, guard, crate::render_cancellation::checkpoint)
            .map(Some)
    }

    /// Broad-phase painter-ordered root indices intersecting `guard` via `RootIndex` BVH
    /// (active on both native and `wasm32` targets). Returns `Ok(None)` when fewer than
    /// 9 roots exist, the BVH was retired by an in-place transform/reorder edit, or
    /// the camera is non-uniform/rotated.
    pub(crate) fn visible_root_indices(
        &self,
        roots: &[String],
        camera: Transform,
        guard: Rect,
    ) -> Result<Option<Vec<usize>>, String> {
        let Some(index) = &self.root_index else {
            return Ok(None);
        };
        self.query_index(index, roots, camera, guard)
    }

    /// Broad-phase painter-ordered child indices for a large container (>16 children)
    /// intersecting `guard` via its per-container `RootIndex` BVH.
    pub(crate) fn visible_child_indices(
        &self,
        parent_id: &str,
        children: &[String],
        camera: Transform,
        guard: Rect,
    ) -> Result<Option<Vec<usize>>, String> {
        let Some(index) = self.child_indices.get(parent_id) else {
            return Ok(None);
        };
        self.query_index(index, children, camera, guard)
    }
    #[cfg(test)]
    pub(crate) fn known_output(&self, id: &str) -> bool {
        self.entries
            .get(id)
            .is_some_and(|e| !matches!(e.bounds, Bounds::Unknown))
    }
    #[cfg(test)]
    pub(crate) fn output_center(&self, id: &str) -> Option<Point> {
        let Bounds::Box(b) = self.entries.get(id)?.bounds else {
            return None;
        };
        Some(Point::new((b[0] + b[2]) * 0.5, (b[1] + b[3]) * 0.5))
    }
    pub(crate) fn bytes(&self) -> usize {
        self.bytes
    }
    fn device_bounds(&self, id: &str, camera: Transform) -> Bounds {
        self.entries.project(id, camera)
    }
    /// The same directed-error support used to reject optical output can
    /// certify page background. Unknown is distinct from an empty subtree.
    pub(crate) fn paint_bounds(&self, id: &str, camera: Transform) -> Option<Option<[f64; 4]>> {
        match self.device_bounds(id, camera) {
            Bounds::Unknown => None,
            Bounds::Empty => Some(None),
            Bounds::Box(b) => b
                .iter()
                .all(|v| v.is_finite() && v.abs() <= 16_000_000.)
                .then_some(Some(b)),
        }
    }
    pub(crate) fn culls(&self, id: &str, camera: Transform, guard: Rect) -> bool {
        outside(self.device_bounds(id, camera), guard)
    }
    #[inline]
    pub(super) fn culls_row(&self, row: u32, camera: Transform, guard: Rect) -> bool {
        outside(self.entries.project_row(row, camera), guard)
    }
    /// Classify a leaf for the tile traversal using a single projection.
    /// An empty subtree can be rejected but has no reusable contour proof.
    pub(crate) fn tile_leaf_support(
        &self,
        id: &str,
        camera: Transform,
        guard: Rect,
    ) -> (bool, bool) {
        match self.device_bounds(id, camera) {
            Bounds::Empty => (true, false),
            Bounds::Unknown => (false, false),
            Bounds::Box(b) => {
                let x = f64::from(guard.x);
                let y = f64::from(guard.y);
                let right = x + f64::from(guard.w);
                let bottom = y + f64::from(guard.h);
                let outside = b[2] < x || b[3] < y || b[0] > right || b[1] > bottom;
                let enclosed = b.iter().all(|v| v.is_finite())
                    && b[0] >= x
                    && b[1] >= y
                    && b[2] <= right
                    && b[3] <= bottom;
                (outside, enclosed)
            }
        }
    }
    /// Finite support strictly inside `guard`. Empty and unknown stay false:
    /// only a proved box may reuse device contours flattened for a wider guard.
    pub(crate) fn enclosed(&self, id: &str, camera: Transform, guard: Rect) -> bool {
        match self.device_bounds(id, camera) {
            Bounds::Box(b) if b.iter().all(|v| v.is_finite()) => {
                b[0] >= f64::from(guard.x)
                    && b[1] >= f64::from(guard.y)
                    && b[2] <= f64::from(guard.x) + f64::from(guard.w)
                    && b[3] <= f64::from(guard.y) + f64::from(guard.h)
            }
            _ => false,
        }
    }
}
#[cfg(all(not(target_arch = "wasm32"), feature = "mapped-source-snapshot"))]
pub(crate) fn source_root_bounds(words: [u64; 15], camera: Transform) -> Option<Option<[f64; 4]>> {
    if [9, 10, 13, 14].iter().any(|&i| words[i] > u32::MAX as u64) || words[10] < words[9] {
        return None;
    }
    let bounds = match words[0] {
        1 => Bounds::Empty,
        2 => {
            let b = std::array::from_fn(|i| f64::from_bits(words[i + 1]));
            if b.iter().any(|v| !v.is_finite()) || b[0] > b[2] || b[1] > b[3] {
                return None;
            }
            Bounds::Box(b)
        }
        _ => return None,
    };
    let values = [5, 6, 7, 8, 11, 12].map(|i| f64::from_bits(words[i]));
    if values.iter().any(|v| !v.is_finite() || *v < 0.) {
        return None;
    }
    let entry = Entry {
        bounds,
        magnitude: [values[0], values[1]],
        linear: values[2],
        translation: values[3],
        depth: words[9] as u32,
        max_depth: words[10] as u32,
        own_halo: values[4],
        path_halo: values[5],
        own_fixed: words[13] as u32,
        fixed_path: words[14] as u32,
    };
    match projected_entry(&entry, camera) {
        Bounds::Unknown => None,
        Bounds::Empty => Some(None),
        Bounds::Box(b) => Some(Some(b)),
    }
}
pub(crate) struct Cache {
    pub(crate) revision: u64,
    pub(crate) page: String,
    pub(crate) quantized: bool,
    pub(crate) index: std::sync::Arc<WorldSupport>,
    pub(crate) margin: Option<std::sync::Arc<crate::margin_index::MarginIndex>>,
    pub(crate) properties: crate::gpu::PageProperties,
}
impl Cache {
    pub(crate) fn bytes(&self) -> usize {
        self.index
            .bytes()
            .saturating_add(self.margin.as_ref().map_or(0, |m| m.bytes()))
    }
}
impl Clone for Cache {
    fn clone(&self) -> Self {
        Self {
            revision: self.revision,
            page: self.page.clone(),
            quantized: self.quantized,
            index: self.index.clone(),
            margin: self.margin.clone(),
            properties: self.properties,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn document() -> Document {
        serde_json::from_value(json!({"schemaVersion":16,"id":"d","name":"world",
        "pages":[{"id":"p","name":"p","children":["root"],"background":"#ffffff"}],"nodes":{
            "root":{"id":"root","kind":"group","width":1,"height":1,"children":["leaf"]},
            "leaf":{"id":"leaf","kind":"rectangle","width":20,"height":10,"transform":[1,0,0,1,10000,10000],"fills":[{"kind":"solid","color":"#abcdef"}]}
        }})).unwrap()
    }
    #[test]
    fn a_root_move_forgets_descendants_but_keeps_other_roots() {
        let mut doc = document();
        doc.pages[0].children.push("cold".into());
        doc.nodes.insert(
            "cold".to_owned(),
            serde_json::from_value(json!({
                "id":"cold","kind":"rectangle","width":10,"height":10,
                "transform":[1,0,0,1,10000,10000],"fills":[{"kind":"solid","color":"#112233"}]
            }))
            .unwrap(),
        );
        let mut support = WorldSupport::build(&doc, &doc.pages[0].children, &Fonts::new(), LIMIT)
            .unwrap()
            .unwrap();
        let query = Rect::new(0, 0, 64, 64);
        assert!(support.culls("leaf", Transform::default(), query));
        let bytes = support.bytes();
        support.invalidate_subtrees(&doc, std::iter::once("root"));
        assert!(!support.culls("root", Transform::default(), query));
        assert!(!support.culls("leaf", Transform::default(), query));
        assert!(support.culls("cold", Transform::default(), query));
        assert_eq!(support.bytes(), bytes);
    }
    #[test]
    fn stable_world_bounds_follow_new_cameras_without_reusing_device_samples() {
        let d = document();
        let f = Fonts::new();
        let index = WorldSupport::build(&d, &d.pages[0].children, &f, LIMIT)
            .unwrap()
            .unwrap();
        assert!(index.culls("root", Transform::default(), Rect::new(0, 0, 64, 64)));
        for scale in [0.001, 0.125, 1., 9.5, 64., 128.] {
            let camera = Transform([
                scale,
                0.,
                0.,
                scale,
                -10000. * scale + 0.25,
                -10000. * scale + 0.375,
            ]);
            assert!(!index.culls("root", camera, Rect::new(0, 0, 64, 64)));
        }
        assert!(index.bytes() <= LIMIT);
        assert!(
            WorldSupport::build(&d, &d.pages[0].children, &f, 1)
                .unwrap()
                .is_none()
        );
    }
    #[test]
    fn unknown_backdrops_and_masks_cannot_certify_a_whole_island() {
        for mode in 0..2 {
            let mut d = document();
            let n = d.nodes.get_mut("leaf").unwrap();
            match mode {
                0 => n.mask = true,
                1 => {
                    n.effects = serde_json::from_value(
                        json!([{"kind":"background-blur","radius":1,"color":"#000000"}]),
                    )
                    .unwrap()
                }
                _ => {
                    n.strokes = serde_json::from_value(
                        json!([{"width":1,"paint":{"kind":"solid","color":"#000000"}}]),
                    )
                    .unwrap()
                }
            }
            let index = WorldSupport::build(&d, &d.pages[0].children, &Fonts::new(), LIMIT)
                .unwrap()
                .unwrap();
            assert!(!index.culls("root", Transform::default(), Rect::new(0, 0, 64, 64)));
        }
    }
    #[test]
    fn foreground_shadow_support_keeps_offscreen_casters_that_reach_the_view() {
        let mut d = document();
        let n = d.nodes.get_mut("leaf").unwrap();
        n.transform = Transform([1., 0., 0., 1., -64., 10.]);
        n.effects = serde_json::from_value(
            json!([{"kind":"shadow","radius":16,"x":100,"color":"#000000"}]),
        )
        .unwrap();
        let index = WorldSupport::build(&d, &d.pages[0].children, &Fonts::new(), LIMIT)
            .unwrap()
            .unwrap();
        assert!(!index.culls("root", Transform::default(), Rect::new(0, 0, 64, 64)));
        assert!(index.culls(
            "root",
            Transform([1., 0., 0., 1., -10000., 0.]),
            Rect::new(0, 0, 64, 64)
        ));
    }
    #[test]
    fn alternating_large_translations_and_affine_rounding_cannot_hide_visible_controls() {
        for depth in [1, 8, 32, 128] {
            let mut d = document();
            d.nodes.get_mut("leaf").unwrap().transform = Transform::default();
            let mut world = Transform::default();
            let mut id = "root".to_owned();
            for i in 0..depth {
                let child = format!("g{i}");
                let shift = if i % 2 == 0 {
                    1000000.125
                } else {
                    -1000000.125
                };
                let matrix = Transform([1., 0., 0.0000001, 1., shift, shift * 0.5]);
                let n:Node=serde_json::from_value(json!({"id":child,"kind":"group","width":1,"height":1,"transform":matrix,"children":["leaf"]})).unwrap();
                d.nodes.get_mut(&id).unwrap().children = vec![child.clone()];
                d.nodes.insert(child.clone(), n);
                id = child;
                world = world.concat(matrix);
            }
            let index = WorldSupport::build(&d, &d.pages[0].children, &Fonts::new(), LIMIT)
                .unwrap()
                .unwrap();
            for scale in [0.125, 1., 9.5, 64.] {
                let camera = Transform([
                    scale,
                    0.,
                    0.,
                    scale,
                    -world.0[4] * scale + 0.375,
                    -world.0[5] * scale + 0.125,
                ]);
                let mut actual = camera;
                let mut cursor = "root";
                loop {
                    let n = &d.nodes[cursor];
                    actual = actual.concat(n.transform);
                    if cursor == "leaf" {
                        break;
                    }
                    cursor = &n.children[0];
                }
                let p = actual.point(Point::new(10., 5.));
                let guard = Rect::new(p.x.floor() as i32 - 2, p.y.floor() as i32 - 2, 5, 5);
                assert!(
                    !index.culls("root", camera, guard),
                    "depth {depth}, scale {scale}"
                );
            }
        }
    }
    #[test]
    fn stroke_support_and_fixed_device_neighbours_never_disappear_at_small_scales() {
        let mut d = document();
        let leaf = d.nodes.get_mut("leaf").unwrap();
        leaf.transform = Transform([1., 0., 0., 1., -60., 10.]);
        leaf.strokes = serde_json::from_value(
            json!([{"width":100,"paint":{"kind":"solid","color":"#000000"}}]),
        )
        .unwrap();
        let index = WorldSupport::build(&d, &d.pages[0].children, &Fonts::new(), LIMIT)
            .unwrap()
            .unwrap();
        assert!(!index.culls("root", Transform::default(), Rect::new(0, 0, 64, 64)));
        assert!(index.culls(
            "root",
            Transform([1., 0., 0., 1., -10000., 0.]),
            Rect::new(0, 0, 64, 64)
        ));
        let leaf = d.nodes.get_mut("leaf").unwrap();
        leaf.strokes.clear();
        leaf.transform = Transform([1., 0., 0., 1., -12000., 10.]);
        leaf.effects = serde_json::from_value(json!(
            (0..6)
                .map(|_| json!({"kind":"gaussian-blur","radius":1,"color":"#000000"}))
                .collect::<Vec<_>>()
        ))
        .unwrap();
        let index = WorldSupport::build(&d, &d.pages[0].children, &Fonts::new(), LIMIT)
            .unwrap()
            .unwrap();
        assert!(!index.culls(
            "root",
            Transform([0.001, 0., 0., 0.001, 0., 0.]),
            Rect::new(0, 0, 64, 64)
        ));
        assert!(index.culls("root", Transform::default(), Rect::new(0, 0, 64, 64)));
    }
    #[test]
    fn production_packets_match_unculled_reference_after_zoom_masks_effects_and_mutation() {
        for mode in 0..6 {
            let mut d = document();
            if mode >= 4 {
                d.schema_version = 20;
            }
            let mut near = d.nodes["leaf"].clone();
            near.id = "near".into();
            near.transform = Transform::default();
            if mode == 1 {
                near.effects = serde_json::from_value(
                    json!([{"kind":"shadow","radius":4,"x":3,"y":-1,"color":"#000000"}]),
                )
                .unwrap()
            }
            if mode == 2 {
                near.mask = true;
            }
            if mode == 3 {
                near.strokes = serde_json::from_value(
                    json!([{"width":10,"paint":{"kind":"solid","color":"#abcdef"}}]),
                )
                .unwrap();
            }
            if mode == 4 {
                near.effects = serde_json::from_value(
                    json!([{"kind":"gaussian-blur","radius":4,"color":"#000000"}]),
                )
                .unwrap();
            }
            if mode == 5 {
                near.effects = serde_json::from_value(
                    json!([{"kind":"motion-blur","radius":4,"motionAngle":37,"color":"#000000"}]),
                )
                .unwrap();
            }
            d.nodes
                .get_mut("root")
                .unwrap()
                .children
                .push("near".into());
            d.nodes.insert("near".into(), near);
            let mut actual = crate::Engine::new();
            actual
                .load_document(&serde_json::to_string(&d).unwrap())
                .unwrap();
            for zoom in [1., 2., 0.125, 4., 1.] {
                let mut reference = crate::Engine::new();
                reference
                    .load_document(&serde_json::to_string(&d).unwrap())
                    .unwrap();
                reference.resolve_layout().unwrap();
                reference.world_support = Some(Cache {
                    revision: reference.geo_revision,
                    page: "p".into(),
                    quantized: false,
                    index: std::sync::Arc::new(WorldSupport::disabled()),
                    margin: None,
                    properties: crate::gpu::PageProperties::build(&d, &d.pages[0].children),
                });
                let options:crate::RenderOptions=serde_json::from_value(json!({"pageId":"p","width":64,"height":64,"view":{"x":0.25,"y":0.375,"zoom":zoom},"rasterProfile":"figmaSubpixel"})).unwrap();
                assert_eq!(
                    serde_json::to_value(actual.compile_gpu(&options).unwrap()).unwrap(),
                    serde_json::to_value(reference.compile_gpu(&options).unwrap()).unwrap(),
                    "mode {mode} zoom {zoom}"
                );
            }
            d.nodes.get_mut("leaf").unwrap().transform = Transform([1., 0., 0., 1., 30., 10.]);
            actual
                .load_document(&serde_json::to_string(&d).unwrap())
                .unwrap();
            assert!(actual.world_support.is_none());
            let options:crate::RenderOptions=serde_json::from_value(json!({"pageId":"p","width":64,"height":64,"view":{"x":0,"y":0,"zoom":1},"rasterProfile":"figmaSubpixel"})).unwrap();
            let mut fresh = crate::Engine::new();
            fresh
                .load_document(&serde_json::to_string(&d).unwrap())
                .unwrap();
            assert_eq!(
                serde_json::to_value(actual.compile_gpu(&options).unwrap()).unwrap(),
                serde_json::to_value(fresh.compile_gpu(&options).unwrap()).unwrap()
            );
        }
    }
    #[test]
    fn rigid_parent_translation_keeps_sibling_certificates_and_matches_a_fresh_packet() {
        let mut document = json!({"schemaVersion":5,"id":"pace","name":"pace",
        "pages":[{"id":"p","name":"p","background":"#f4f5f7","children":["frame","sibling"]}],
        "nodes":{
            "frame":{"id":"frame","kind":"frame","width":80,"height":70,"clip":true,
                "transform":[1,0,0,1,12.5,8.25],"children":["child"],
                "fills":[{"kind":"solid","color":"#ffffff"}],
                "effects":[{"kind":"shadow","radius":3,"x":2,"y":1,"color":"#000000","opacity":0.4}]},
            "child":{"id":"child","kind":"rectangle","width":18,"height":14,
                "transform":[1,0,0,1,6,5],"fills":[{"kind":"solid","color":"#2468ce"}],
                "strokes":[{"width":1,"paint":{"kind":"solid","color":"#142536"}}]},
            "sibling":{"id":"sibling","kind":"ellipse","width":16,"height":16,
                "transform":[1,0,0,1,4000,20],"fills":[{"kind":"solid","color":"#d04a38"}]}
        }});
        let mut engine = crate::Engine::new();
        engine.load_document(&document.to_string()).unwrap();
        let options: crate::RenderOptions =
            serde_json::from_value(json!({"pageId":"p","width":96,"height":64,
            "view":{"x":0.25,"y":0.5,"zoom":1.5},"rasterProfile":"figmaSubpixel"}))
            .unwrap();
        let _ = engine.compile_gpu(&options).unwrap();
        let before = engine.world_support.as_ref().unwrap();
        assert!(before.index.entries.contains_key("sibling"));
        assert!(before.index.entries.contains_key("frame"));
        assert!(before.index.entries.contains_key("child"));
        let moved = Transform([1., 0., 0., 1., 28.5, 14.25]);
        assert!(
            engine
                .apply_interaction_transforms(&[("frame".into(), moved)].into())
                .unwrap()
        );
        let after = engine.world_support.as_ref().unwrap();
        assert_eq!(after.revision, engine.geo_revision);
        assert!(
            after.index.entries.contains_key("sibling"),
            "untouched geometry must stay certified"
        );
        assert!(!after.index.entries.contains_key("frame"));
        assert!(!after.index.entries.contains_key("child"));
        document["nodes"]["frame"]["transform"] = json!(moved);
        let mut fresh = crate::Engine::new();
        fresh.load_document(&document.to_string()).unwrap();
        assert_eq!(
            serde_json::to_value(engine.compile_gpu(&options).unwrap()).unwrap(),
            serde_json::to_value(fresh.compile_gpu(&options).unwrap()).unwrap()
        );
        // A second sample must not resurrect the moved subtree from the stale certificate.
        let again = Transform([1., 0., 0., 1., 40.5, 18.25]);
        assert!(
            engine
                .apply_interaction_transforms(&[("frame".into(), again)].into())
                .unwrap()
        );
        assert!(
            engine
                .world_support
                .as_ref()
                .unwrap()
                .index
                .entries
                .contains_key("sibling")
        );
        assert!(
            !engine
                .world_support
                .as_ref()
                .unwrap()
                .index
                .entries
                .contains_key("child")
        );
        document["nodes"]["frame"]["transform"] = json!(again);
        fresh.load_document(&document.to_string()).unwrap();
        assert_eq!(
            serde_json::to_value(engine.compile_gpu(&options).unwrap()).unwrap(),
            serde_json::to_value(fresh.compile_gpu(&options).unwrap()).unwrap()
        );
    }
    #[test]
    fn chained_backdrop_compilation_matches_unculled_reference() {
        let mut d:Document=serde_json::from_value(json!({"schemaVersion":20,"id":"chain","name":"chain","colorManagement":crate::color::ColorSettings::default(),
            "pages":[{"id":"p","name":"p","background":"#ffffff","children":["root"]}],"nodes":{
                "root":{"id":"root","kind":"group","width":1,"height":1,"children":["source","b1","b2","b3"]},
                "source":{"id":"source","kind":"frame","clip":false,"width":6,"height":10,"transform":[1,0,0,1,-74,0],"children":["empty"],"fills":[{"kind":"solid","color":"#ff0000"}]},
                "empty":{"id":"empty","kind":"rectangle","width":1,"height":1},
                "b1":{"id":"b1","kind":"rectangle","width":25,"height":32,"transform":[1,0,0,1,-50,0],"effects":[{"kind":"background-blur","radius":25,"color":"#000000"}]},
                "b2":{"id":"b2","kind":"rectangle","width":25,"height":32,"transform":[1,0,0,1,-25,0],"effects":[{"kind":"background-blur","radius":25,"color":"#000000"}]},
                "b3":{"id":"b3","kind":"rectangle","width":25,"height":32,"effects":[{"kind":"background-blur","radius":25,"color":"#000000"}]}
            }})).unwrap();
        for clip in [false, true] {
            d.nodes.get_mut("source").unwrap().clip = clip;
            let mut actual = crate::Engine::new();
            actual
                .load_document(&serde_json::to_string(&d).unwrap())
                .unwrap();
            let mut reference = crate::Engine::new();
            reference
                .load_document(&serde_json::to_string(&d).unwrap())
                .unwrap();
            reference.resolve_layout().unwrap();
            reference.world_support = Some(Cache {
                revision: reference.geo_revision,
                page: "p".into(),
                quantized: false,
                index: std::sync::Arc::new(WorldSupport::disabled()),
                margin: None,
                properties: crate::gpu::PageProperties::build(&d, &d.pages[0].children),
            });
            let options=json!({"pageId":"p","width":16,"height":16,"view":{"x":0,"y":0,"zoom":1},"rasterProfile":"figmaSubpixel","gpuViewport":{"x":0,"y":0,"w":16,"h":16}}).to_string();
            let a = actual.compile_gpu_request(&options).unwrap();
            let b = reference.compile_gpu_request(&options).unwrap();
            assert_eq!(
                serde_json::to_string(&serde_json::to_value(a).unwrap()).unwrap(),
                serde_json::to_string(&serde_json::to_value(b).unwrap()).unwrap(),
                "clip={clip}"
            );
        }
    }
    #[test]
    fn build_output_roots_is_bit_exact_with_build_output_and_retain_roots() {
        let mut nodes = serde_json::Map::new();
        let mut stage_children = Vec::new();
        for i in 0..16 {
            let root = format!("artboard-{i}");
            let child = format!("rect-{i}");
            let hidden = format!("hidden-{i}");
            stage_children.push(json!(root));
            nodes.insert(root.clone(), json!({
                "id": root, "kind": "frame", "width": 120, "height": 80,
                "transform": [1.0, 0.0, 0.0, 1.0, (i as f64) * 150.5, (i as f64) * 23.25],
                "children": [child, hidden],
                "effects": if i % 3 == 0 { json!([{"kind": "shadow", "radius": 4.5, "x": 1.5, "y": 2.0, "color": "#000000"}]) } else { json!([]) }
            }));
            nodes.insert(child.clone(), json!({
                "id": child, "kind": "rectangle", "width": 40, "height": 30,
                "transform": [0.75, 0.125, -0.125, 0.75, 10.25, 8.5],
                "fills": [{"kind": "solid", "color": "#3366ff"}],
                "strokes": if i % 2 == 0 { json!([{"width": 2.0, "paint": {"kind": "solid", "color": "#111111"}}]) } else { json!([]) },
                "effects": if i % 4 == 0 { json!([{"kind": "gaussian-blur", "radius": 3.0, "color": "#000000"}]) } else { json!([]) }
            }));
            nodes.insert(
                hidden.clone(),
                json!({
                    "id": hidden, "kind": "ellipse", "visible": false, "width": 20, "height": 20,
                    "fills": [{"kind": "solid", "color": "#ff0000"}]
                }),
            );
        }
        nodes.insert(
            "stage".into(),
            json!({
                "id": "stage", "kind": "frame", "width": 4000, "height": 1000,
                "transform": [1.0, 0.0, 0.0, 1.0, 12.0, -7.0],
                "children": stage_children
            }),
        );
        let doc: Document = serde_json::from_value(json!({
            "schemaVersion": 20, "id": "roots-exact", "name": "roots-exact",
            "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["stage"]}],
            "nodes": nodes
        }))
        .unwrap();
        let roots = doc.nodes["stage"].children.clone();
        let fonts = Fonts::new();
        let mut reference = WorldSupport::build_output(&doc, &["stage".into()], &fonts, LIMIT)
            .unwrap()
            .unwrap();
        reference.retain_roots(&roots);
        let shared = crate::renderer::SharedDocument::from(doc);
        let cancel = std::sync::atomic::AtomicBool::new(false);
        let fast =
            WorldSupport::build_output_roots(&shared, "stage", &roots, &fonts, LIMIT, &cancel)
                .unwrap()
                .unwrap();
        assert_eq!(fast.entries.len(), reference.entries.len());
        for id in &roots {
            let a = fast.entries.get(id).expect("fast root");
            let b = reference.entries.get(id).expect("reference root");
            let bounds_bits = |bounds: Bounds| match bounds {
                Bounds::Unknown => (0u8, [0u64; 4]),
                Bounds::Empty => (1u8, [0u64; 4]),
                Bounds::Box(v) => (2u8, v.map(f64::to_bits)),
            };
            assert_eq!(
                bounds_bits(a.bounds),
                bounds_bits(b.bounds),
                "bounds mismatch on {id}"
            );
            assert_eq!(
                a.magnitude.map(f64::to_bits),
                b.magnitude.map(f64::to_bits),
                "magnitude mismatch on {id}"
            );
            assert_eq!(
                a.linear.to_bits(),
                b.linear.to_bits(),
                "linear mismatch on {id}"
            );
            assert_eq!(
                a.translation.to_bits(),
                b.translation.to_bits(),
                "translation mismatch on {id}"
            );
            assert_eq!(
                (a.depth, a.max_depth, a.own_fixed, a.fixed_path),
                (b.depth, b.max_depth, b.own_fixed, b.fixed_path)
            );
            assert_eq!(
                (a.own_halo.to_bits(), a.path_halo.to_bits()),
                (b.own_halo.to_bits(), b.path_halo.to_bits())
            );
        }
    }

    #[test]
    fn marker_arrow_under_nonuniform_scale_is_never_culled_by_world_support_or_early_bounds() {
        let doc: Document = serde_json::from_value(json!({
            "schemaVersion": 8,
            "id": "arrow-cull",
            "name": "arrow-cull",
            "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["seg"]}],
            "nodes": {
                "seg": {
                    "id": "seg",
                    "kind": "vector",
                    "width": 10,
                    "height": 10,
                    "transform": [0.01, 0, 0, 1, 100, 500],
                    "network": {
                        "vertices": [{"id": "a", "x": 0, "y": 0}, {"id": "b", "x": 10, "y": 10}],
                        "edges": [{"id": "e", "from": "a", "to": "b"}],
                        "fillRule": "nonzero"
                    },
                    "strokes": [{
                        "width": 100,
                        "endMarker": "arrow",
                        "paint": {"kind": "solid", "color": "#ff0000"}
                    }]
                }
            }
        }))
        .unwrap();
        let support = WorldSupport::build(&doc, &doc.pages[0].children, &Fonts::new(), LIMIT)
            .unwrap()
            .unwrap();
        // Arrow tip wing reaches y ~ 85 under [0.01, 0, 0, 1, 100, 500].
        assert!(
            !support.culls("seg", Transform::default(), Rect::new(0, 80, 200, 16)),
            "WorldSupport must not cull visible Marker::Arrow wing pixels"
        );
        let doc_json = serde_json::to_string(&doc).unwrap();
        let mut actual = crate::Engine::new();
        actual.load_document(&doc_json).unwrap();
        let mut reference = crate::Engine::new();
        reference.load_document(&doc_json).unwrap();
        reference.resolve_layout().unwrap();
        reference.world_support = Some(Cache {
            revision: reference.geo_revision,
            page: "p".into(),
            quantized: false,
            index: std::sync::Arc::new(WorldSupport::disabled()),
            margin: None,
            properties: crate::gpu::PageProperties::build(&doc, &doc.pages[0].children),
        });
        let crop_opts: crate::RenderOptions = serde_json::from_value(json!({
            "pageId": "p",
            "width": 200,
            "height": 16,
            "view": {"x": 0, "y": -80, "zoom": 1},
            "rasterProfile": "figmaSubpixel"
        }))
        .unwrap();
        let actual_rgba = actual.render(&crop_opts).unwrap();
        let ref_rgba = reference.render(&crop_opts).unwrap();
        assert_eq!(actual_rgba, ref_rgba);
        let non_white = actual_rgba
            .chunks_exact(4)
            .filter(|px| px[0] != 255 || px[1] != 255 || px[2] != 255)
            .count();
        assert!(
            non_white > 0,
            "expected visible arrow wing pixels in y=[80..96]"
        );
        let gpu_actual = actual.compile_gpu(&crop_opts).unwrap();
        let gpu_ref = reference.compile_gpu(&crop_opts).unwrap();
        assert_eq!(
            serde_json::to_value(&gpu_actual).unwrap(),
            serde_json::to_value(&gpu_ref).unwrap()
        );
        assert!(
            !gpu_actual.nodes.is_empty(),
            "GPU compile must emit the arrow node"
        );
    }

    #[test]
    fn sharp_shadow_spread_miter_tip_is_never_culled_by_world_support_or_early_bounds() {
        let doc: Document = serde_json::from_value(json!({
            "schemaVersion": 20,
            "id": "shadow-miter-cull",
            "name": "shadow-miter-cull",
            "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": ["tri"]}],
            "nodes": {
                "tri": {
                    "id": "tri",
                    "kind": "vector",
                    "width": 100,
                    "height": 24,
                    "transform": [1, 0, 0, 1, 10, 100],
                    "network": {
                        "vertices": [
                            {"id": "a", "x": 0, "y": 0},
                            {"id": "b", "x": 100, "y": 12},
                            {"id": "c", "x": 0, "y": 24}
                        ],
                        "edges": [
                            {"id": "e1", "from": "a", "to": "b"},
                            {"id": "e2", "from": "b", "to": "c"},
                            {"id": "e3", "from": "c", "to": "a"}
                        ],
                        "fillRule": "nonzero"
                    },
                    "fills": [{"kind": "solid", "color": "#ff0000"}],
                    "effects": [{
                        "kind": "shadow",
                        "radius": 0,
                        "spread": 40,
                        "x": 0,
                        "y": 0,
                        "color": "#0000ff",
                        "opacity": 1.0,
                        "shadowKnockout": true
                    }]
                }
            }
        }))
        .unwrap();
        let support = WorldSupport::build(&doc, &doc.pages[0].children, &Fonts::new(), LIMIT)
            .unwrap()
            .unwrap();
        // Mitered spread extends out to x ~ 445.
        assert!(
            !support.culls("tri", Transform::default(), Rect::new(380, 90, 80, 44)),
            "WorldSupport must include rotated_spread_extra_outset for sharp shadow spread miters"
        );
        let doc_json = serde_json::to_string(&doc).unwrap();
        let mut actual = crate::Engine::new();
        actual.load_document(&doc_json).unwrap();
        let mut reference = crate::Engine::new();
        reference.load_document(&doc_json).unwrap();
        reference.resolve_layout().unwrap();
        reference.world_support = Some(Cache {
            revision: reference.geo_revision,
            page: "p".into(),
            quantized: false,
            index: std::sync::Arc::new(WorldSupport::disabled()),
            margin: None,
            properties: crate::gpu::PageProperties::build(&doc, &doc.pages[0].children),
        });
        let tip_opts: crate::RenderOptions = serde_json::from_value(json!({
            "pageId": "p",
            "width": 80,
            "height": 44,
            "view": {"x": -380, "y": -90, "zoom": 1},
            "rasterProfile": "figmaSubpixel"
        }))
        .unwrap();
        let actual_rgba = actual.render(&tip_opts).unwrap();
        let ref_rgba = reference.render(&tip_opts).unwrap();
        assert_eq!(actual_rgba, ref_rgba);
        let blue_pixels = actual_rgba
            .chunks_exact(4)
            .filter(|px| px[0] == 0 && px[1] == 0 && px[2] == 255)
            .count();
        assert!(
            blue_pixels > 0,
            "expected visible blue shadow miter tip in x=[380..460]"
        );
    }

    #[test]
    fn spatial_3d_nodes_yield_unknown_world_support_bounds() {
        let mut d = document();
        d.schema_version = 24;
        d.nodes.get_mut("leaf").unwrap().spatial = Some(Box::new(
            serde_json::from_value(json!({
                "pose": {
                    "rotateX": 45, "rotateY": 30, "rotateZ": 0, "depth": 0,
                    "origin": [0.5, 0.5], "backfaceVisible": true, "visible": true
                }
            }))
            .unwrap(),
        ));
        let support = WorldSupport::build(&d, &d.pages[0].children, &Fonts::new(), LIMIT)
            .unwrap()
            .unwrap();
        assert!(!support.known_output("leaf"));
        assert!(!support.known_output("root"));
        assert!(!support.culls("leaf", Transform::default(), Rect::new(0, 0, 64, 64)));
        assert!(!support.culls("root", Transform::default(), Rect::new(0, 0, 64, 64)));
    }

    #[test]
    fn root_index_bvh_matches_linear_cull_and_retires_cleanly_on_mutation() {
        let mut nodes = serde_json::Map::new();
        let mut roots = Vec::new();
        for i in 0..32 {
            let id = format!("r-{i}");
            roots.push(id.clone());
            nodes.insert(
                id.clone(),
                json!({
                    "id": id,
                    "kind": "rectangle",
                    "width": 24,
                    "height": 18,
                    "transform": [1.0, 0.0, 0.0, 1.0, (i as f64) * 200.0, (i as f64) * 50.0],
                    "fills": [{"kind": "solid", "color": "#2266dd"}]
                }),
            );
        }
        let doc: Document = serde_json::from_value(json!({
            "schemaVersion": 20,
            "id": "bvh-test",
            "name": "bvh-test",
            "pages": [{"id": "p", "name": "p", "background": "#ffffff", "children": roots}],
            "nodes": nodes
        }))
        .unwrap();
        let page_roots = &doc.pages[0].children;
        let mut support = WorldSupport::build(&doc, page_roots, &Fonts::new(), LIMIT)
            .unwrap()
            .unwrap();
        let camera = Transform([1.25, 0.0, 0.0, 1.25, -450.0, -100.0]);
        let guard = Rect::new(0, 0, 320, 200);
        let bvh_visible = support
            .visible_root_indices(page_roots, camera, guard)
            .unwrap()
            .expect("RootIndex BVH must be active for >8 roots");
        let linear_visible: Vec<usize> = page_roots
            .iter()
            .enumerate()
            .filter_map(|(idx, id)| (!support.culls(id, camera, guard)).then_some(idx))
            .collect();
        assert_eq!(bvh_visible, linear_visible);
        assert!(bvh_visible.len() < page_roots.len());

        let bytes_before = support.bytes();
        support.invalidate_subtrees(&doc, std::iter::once("r-2"));
        assert_eq!(support.bytes(), bytes_before);
        assert!(
            support
                .visible_root_indices(page_roots, camera, guard)
                .unwrap()
                .is_none(),
            "retired RootIndex must fall back cleanly after subtree invalidation"
        );
    }

    #[test]
    fn large_container_child_bvh_matches_linear_cull_and_tile_packets_match_reference() {
        let mut nodes = serde_json::Map::new();
        let mut children = Vec::new();
        for i in 0..48 {
            let id = format!("c-{i}");
            children.push(id.clone());
            nodes.insert(
                id.clone(),
                json!({
                    "id": id,
                    "kind": "rectangle",
                    "width": 30,
                    "height": 20,
                    "transform": [1.0, 0.0, 0.0, 1.0, (i as f64) * 180.0, (i % 4) as f64 * 40.0],
                    "fills": [{"kind": "solid", "color": "#2a7de1"}]
                }),
            );
        }
        nodes.insert(
            "board".into(),
            json!({
                "id": "board",
                "kind": "frame",
                "width": 9000,
                "height": 400,
                "clip": false,
                "children": children,
                "fills": [{"kind": "solid", "color": "#ffffff"}]
            }),
        );
        let doc: Document = serde_json::from_value(json!({
            "schemaVersion": 20,
            "id": "child-bvh-test",
            "name": "child-bvh-test",
            "pages": [{"id": "p", "name": "p", "background": "#f0f0f0", "children": ["board"]}],
            "nodes": nodes
        }))
        .unwrap();
        let fonts = Fonts::new();
        let mut support = WorldSupport::build(&doc, &doc.pages[0].children, &fonts, LIMIT)
            .unwrap()
            .unwrap();
        let board_children = doc.nodes["board"].render_children();
        let camera = Transform([1.0, 0.0, 0.0, 1.0, -720.0, 0.0]);
        let guard = Rect::new(0, 0, 256, 256);
        let visible = support
            .visible_child_indices("board", board_children, camera, guard)
            .unwrap()
            .expect("per-container child BVH must be active for >16 children");
        let linear: Vec<usize> = board_children
            .iter()
            .enumerate()
            .filter_map(|(idx, cid)| (!support.culls(cid, camera, guard)).then_some(idx))
            .collect();
        assert_eq!(visible, linear);
        assert!(visible.len() < board_children.len());

        // Tile-local compilation with SKIP_CULLED + child BVH must be packet-identical to unculled reference.
        let serialized = serde_json::to_string(&doc).unwrap();
        let mut actual = crate::Engine::new();
        actual.load_document(&serialized).unwrap();
        let mut reference = crate::Engine::new();
        reference.load_document(&serialized).unwrap();
        reference.resolve_layout().unwrap();
        reference.world_support = Some(Cache {
            revision: reference.geo_revision,
            page: "p".into(),
            quantized: false,
            index: std::sync::Arc::new(WorldSupport::disabled()),
            margin: None,
            properties: crate::gpu::PageProperties::build(&doc, &doc.pages[0].children),
        });
        for x in [0, 256, 512] {
            let req = json!({
                "pageId": "p",
                "width": 1024,
                "height": 256,
                "view": {"x": -720.0, "y": 0.0, "zoom": 1.0},
                "rasterProfile": "figmaSubpixel",
                "gpuViewport": {"x": x, "y": 0, "w": 256, "h": 256}
            })
            .to_string();
            let a = actual.compile_gpu_request(&req).unwrap();
            let b = reference.compile_gpu_request(&req).unwrap();
            assert_eq!(
                serde_json::to_value(a).unwrap(),
                serde_json::to_value(b).unwrap(),
                "tile x={x} mismatch"
            );
        }

        // Retiring invalidates child BVH cleanly.
        support.invalidate_subtrees(&doc, std::iter::once("c-3"));
        assert!(
            support
                .visible_child_indices("board", board_children, camera, guard)
                .unwrap()
                .is_none()
        );
    }

    #[test]
    fn conservative_text_bounds_contain_actual_glyph_outlines_and_cull_far_offscreen_text() {
        let doc_json = json!({
            "schemaVersion": 38,
            "id": "text-lazy-bounds",
            "name": "Text Lazy Bounds",
            "pages": [{"id": "p", "name": "P", "background": "#ffffff", "children": ["near", "far"]}],
            "nodes": {
                "near": {
                    "id": "near",
                    "kind": "text",
                    "name": "Near",
                    "width": 160,
                    "height": 40,
                    "text": "Hello World!",
                    "fontSize": 18,
                    "transform": [1, 0, 0, 1, 10, 10],
                    "fills": [{"kind": "solid", "color": "#111111"}]
                },
                "far": {
                    "id": "far",
                    "kind": "text",
                    "name": "Far",
                    "width": 120,
                    "height": 32,
                    "text": "Offscreen Label",
                    "fontSize": 14,
                    "transform": [1, 0, 0, 1, 50000, 50000],
                    "fills": [{"kind": "solid", "color": "#111111"}]
                }
            }
        });
        let doc: Document = serde_json::from_value(doc_json).unwrap();
        let fonts = Fonts::default();
        let near = &doc.nodes["near"];
        let Bounds::Box(conservative) = conservative_text_local_bounds(near).unwrap() else {
            panic!("expected conservative box for plain horizontal text");
        };
        if let Ok(path) = fonts.node_path_shared(near)
            && let Bounds::Box(exact) = path_bounds(&path)
        {
            assert!(conservative[0] <= exact[0]);
            assert!(conservative[1] <= exact[1]);
            assert!(conservative[2] >= exact[2]);
            assert!(conservative[3] >= exact[3]);
        }
        let support = WorldSupport::build(&doc, &doc.pages[0].children, &fonts, LIMIT)
            .unwrap()
            .unwrap();
        let camera = Transform::default();
        let viewport = Rect {
            x: 0,
            y: 0,
            w: 256,
            h: 256,
        };
        assert!(!support.culls("near", camera, viewport));
        assert!(support.culls("far", camera, viewport));
    }
}
