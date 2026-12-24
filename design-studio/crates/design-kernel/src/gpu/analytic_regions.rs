//! Exact device regions for isolated SDR analytic painters. The original
//! scene extent remains the logical zero boundary of every filter pass.
use super::{halo, opaque_interior};
use crate::{
    effects,
    geometry_snapshot::Prepared,
    math::Rect,
    scene::{Document, Effect, Node},
};
use serde::Serialize;
use std::collections::HashMap;

const MAX_SURFACE_PIXELS: usize = 16_777_216;
const MAX_LATTICE: i64 = 1_048_576;

/// Conservative analytic device-coordinate bound shared by GPU region walks.
pub(super) fn bounded_rect(r: Rect) -> bool {
    !r.empty()
        && [r.x, r.y, r.right(), r.bottom()]
            .iter()
            .all(|v| i64::from(*v).abs() <= MAX_LATTICE)
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BoxAxis {
    pub output: Rect,
    pub radius: u32,
    pub axis: usize,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BoxRegion {
    pub input: Rect,
    pub output: Rect,
    pub axes: Vec<BoxAxis>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackdropPatchGroup {
    pub rect: Rect,
    pub nodes: Vec<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackdropRegion {
    #[serde(flatten)]
    pub filter: BoxRegion,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub base_color: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_patch: Option<Rect>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub patch_groups: Vec<BackdropPatchGroup>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub tiles: Vec<BoxRegion>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cache_bounds: Option<Rect>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EffectRegion {
    pub output: Rect,
    pub filter: BoxRegion,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub small_gaussian_sigma: Option<f64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NodeRegion {
    #[serde(skip)]
    pub input: Rect,
    #[serde(skip)]
    pub omit_shadow: bool,
    pub output: Rect,
    pub effects: Vec<EffectRegion>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backdrop: Option<BackdropRegion>,
}

pub(super) struct Plan {
    pub root: Rect,
    pub nodes: HashMap<String, NodeRegion>,
    pub extra_nodes: Vec<(String, String, Rect)>,
}

fn bounded(r: Rect) -> bool {
    r.pixels() <= MAX_SURFACE_PIXELS && r.w.max(r.h) <= 16_384 && bounded_rect(r)
}

fn expand_axis(r: Rect, radius: i32, axis: usize) -> Rect {
    if r.empty() {
        return r;
    }
    if axis == 0 {
        Rect::new(r.x - radius, r.y, r.w + 2 * radius as u32, r.h)
    } else {
        Rect::new(r.x, r.y - radius, r.w, r.h + 2 * radius as u32)
    }
}

fn box_region(radii: [u32; 3], source: Rect, output: Rect, domain: Rect) -> Option<BoxRegion> {
    if !bounded(output) {
        return None;
    }
    let mut bounds = source;
    let mut steps = Vec::new();
    for radius in radii.into_iter().filter(|r| *r > 0) {
        for axis in 0..2 {
            let input = bounds;
            bounds = expand_axis(bounds, radius as i32, axis).intersect(domain);
            steps.push((radius, axis, input, bounds));
        }
    }
    let mut need = output.intersect(bounds);
    let mut axes = Vec::new();
    for (radius, axis, input, _) in steps.into_iter().rev() {
        if need.empty() {
            break;
        }
        if !bounded(need) {
            return None;
        }
        axes.push(BoxAxis {
            output: need,
            radius,
            axis,
        });
        // Box pass centres are integer-aligned. Keep the adjacent sample
        // too, including the original zero boundary at the legacy extent.
        need = expand_axis(need, radius as i32 + 1, axis).intersect(input);
    }
    axes.reverse();
    bounded(need).then_some(BoxRegion {
        input: need,
        output,
        axes,
    })
}

fn radii(effect: &Effect, scale: f64) -> Option<[u32; 3]> {
    let sigma = effect.radius * scale;
    if effect.kind == "gaussian-blur" {
        effects::gaussian_box_radii_region(sigma).ok()
    } else {
        effects::gaussian_box_radii(sigma / 2.).ok()
    }
}

fn shift(r: Rect, x: f64, y: f64) -> Rect {
    if r.empty() {
        return r;
    }
    let left = r.x + x.floor() as i32;
    let top = r.y + y.floor() as i32;
    Rect::new(
        left,
        top,
        r.w + (x.ceil() - x.floor()) as u32,
        r.h + (y.ceil() - y.floor()) as u32,
    )
}

fn bounded_color(value: &str) -> bool {
    super::paint_bound::bounded_srgb(value)
}

fn bounded_paint(paint: &crate::scene::Paint) -> bool {
    !paint.visible
        || paint.blend == "normal"
            && bounded_color(&paint.color)
            && match paint.kind.as_str() {
                "solid" => true,
                "linear" => paint.stops.iter().all(|stop| bounded_color(&stop.color)),
                _ => false,
            }
}

/// Min/max and normalized rational box filters preserve a constant alpha.
/// Certify the full original read neighbourhood, including spread and
/// shifted sampling, before requesting only the sharp local source.
pub(super) fn uniform_inner_shadow(
    node: &Node,
    p: &Prepared,
    output: Rect,
    domain: Rect,
) -> Option<Rect> {
    let mut effects = node.effects.iter().filter(|fx| fx.visible);
    let fx = effects.next()?;
    let mut fills = node.fills.iter().filter(|fill| fill.visible);
    let fill = fills.next()?;
    if fx.kind != "inner-shadow" || effects.next().is_some() || fx.spread == 0. ||
        fx.gradient_blur.is_some() || fx.shadow_knockout || fx.effective_blend() != "normal" ||
        !bounded_color(&fx.color) || !(0. ..=1.).contains(&fx.opacity) ||
        // Opaque Sketch fills can have a separate authored spread contour.
        fill.kind != "solid" || !bounded_paint(fill) || !(0. ..1.).contains(&fill.opacity) ||
        fills.next().is_some() || node.strokes.iter().any(|stroke| crate::individual_stroke::stroke_has_ink(node, stroke)) ||
        !node.render_children().is_empty() ||
        node.mask || node.clip || node.passes_backdrop() || node.tint_paint().is_some() ||
        node.composite_blend() != "normal"
    {
        return None;
    }
    let scale = p.matrix.max_scale();
    let sigma = fx.radius * scale / 2.;
    let spread = (fx.spread * scale).abs().ceil();
    if !(8. ..=512.).contains(&sigma) || !(4. ..=2048.).contains(&spread) {
        return None;
    }
    let [a, b, c, d, _, _] = p.matrix.0;
    let dx = a * fx.x + c * fx.y;
    let dy = b * fx.x + d * fx.y;
    if [dx, dy]
        .iter()
        .any(|v| !v.is_finite() || v.fract() != 0. || v.abs() > 4096.)
    {
        return None;
    }
    let offset = dx.abs().max(dy.abs()) as i32;
    let reach = effects::gaussian_box_radii(sigma)
        .ok()?
        .into_iter()
        .sum::<u32>() as i32;
    let needed = output.expand(offset + 8);
    let support = needed.expand(reach + spread as i32 + 8);
    let [left, top, right, bottom] = crate::coverage::rectangle(&p.fill)?;
    if !bounded(support)
        || support.intersect(domain) != support
        || f64::from(support.x) < left
        || f64::from(support.y) < top
        || f64::from(support.right()) > right
        || f64::from(support.bottom()) > bottom
    {
        return None;
    }
    Some(needed)
}

/// Local demand for a single outer shadow in a foreground-only tile. Styled
/// text is a group of filled outlines in the prepared document. Its coverage
/// is known without treating the whole effect halo as painted glyphs.
pub(super) fn solid_shadow(
    doc: &Document,
    node: &Node,
    prepared: &HashMap<String, Prepared>,
    requested: Rect,
    domain: Rect,
) -> Option<NodeRegion> {
    let mut effects = node.effects.iter().filter(|effect| effect.visible);
    let effect = effects.next()?;
    if effect.kind != "shadow"
        || effects.next().is_some()
        || effect.spread != 0.
        || effect.x != 0.
        || effect.y != 0.
        || effect.gradient_blur.is_some()
        || !bounded_color(&effect.color)
        || node.render_children().len() > 64
        || doc.mask_child(node).is_some()
    {
        return None;
    }
    let p = prepared.get(&node.id)?;
    let sigma = effect.radius * p.matrix.max_scale() / 2.;
    if !(32. ..=512.).contains(&sigma) {
        return None;
    }
    let support = |n: &Node| -> Option<Rect> {
        if n.mask
            || n.clip
            || doc.node_passes_backdrop(n)
            || n.tint_paint().is_some()
            || n.composite_blend() != "normal"
            || n.strokes
                .iter()
                .any(|stroke| stroke.visible && stroke.width > 0.)
            || n.background_fills()
                .any(|paint| paint.visible && (paint.kind != "solid" || !bounded_paint(paint)))
        {
            return None;
        }
        if n.background_fills().any(|paint| paint.visible) {
            Some(prepared.get(&n.id)?.fill_program_bounds)
        } else {
            Some(Rect::default())
        }
    };
    let mut sharp = support(node)?;
    for id in node.render_children() {
        let child = doc.nodes.get(id)?;
        if !child.visible {
            continue;
        }
        if !child.render_children().is_empty() || child.effects.iter().any(|effect| effect.visible)
        {
            return None;
        }
        sharp = sharp.union(support(child)?);
    }
    if sharp.empty() {
        return None;
    }
    // All six existing H/V rounding boundaries and the original logical
    // transparent boundary survive each crop. Retain bilinear neighbours
    // for the final sharp/shadow composite as well as each filter read.
    let output = requested.expand(2).intersect(domain);
    let sharp = sharp.expand(2).intersect(domain);
    if output.empty() || sharp.empty() {
        return None;
    }
    let filter = box_region(
        effects::gaussian_box_radii(sigma).ok()?,
        sharp,
        output.expand(2).intersect(domain),
        domain,
    )?;
    let input = output.union(filter.input);
    if !bounded(input) {
        return None;
    }
    Some(NodeRegion {
        input,
        output,
        effects: vec![EffectRegion {
            output,
            filter,
            small_gaussian_sigma: None,
        }],
        backdrop: None,
        omit_shadow: false,
    })
}

/// Interior where an isolated frame contributes the same opaque color at every
/// texel before its children paint. Equal samples are a fixed point of each
/// correctly rounded normalized box pass.
fn solid_frame_interior<'a>(n: &'a Node, p: &Prepared) -> Option<(Rect, &'a str)> {
    if n.kind != "frame"
        || !n.clip
        || n.opacity != 1.
        || n.blend != "normal"
        || n.mask
        || n.boolean_operation.is_some()
        || n.spatial.is_some()
        || n.repeat.is_some()
        || n.corner_radius != 0.
        || n.radii.iter().any(|r| *r != 0.)
        || n.smoothing != 0.
        || p.matrix.0[1] != 0.
        || p.matrix.0[2] != 0.
        || n.effects.iter().any(|e| e.visible)
        || n.strokes.iter().any(|s| s.visible && s.width > 0.)
    {
        return None;
    }
    let mut paints = n.background_fills().filter(|p| p.visible);
    let color = paints.next()?;
    if paints.next().is_some()
        || color.kind != "solid"
        || color.opacity != 1.
        || color.blend != "normal"
        || !crate::color::parse(&color.color, crate::color::ColorSpace::Srgb)
            .is_ok_and(|(_, _, alpha)| alpha == 1.)
    {
        return None;
    }
    // Use the full primitive hull rather than a geometry program cropped to
    // this tile. Exclude silhouette cells that can contain partial coverage.
    Some((
        crate::geometry_support::primitive_device_box(n, p.matrix)?.expand(-2),
        &color.color,
    ))
}

/// A backdrop reads its neighbours but only writes inside the layer's sharp
/// silhouette. Foreground blurs/shadows can then expand that write support.
/// Never infer empty support from geometry that a narrower tile guard culled.
fn prior_paint_bounds(n: &Node, p: &Prepared) -> Option<Rect> {
    if !matches!(n.kind.as_str(), "rectangle" | "ellipse")
        || !n.render_children().is_empty()
        || n.spatial.is_some()
        || n.repeat.is_some()
        || n.boolean_operation.is_some()
        || n.mask
        || n.passes_backdrop()
        || n.composite_blend() != "normal"
        || n.strokes
            .iter()
            .any(|stroke| stroke.visible && stroke.width > 0.)
    {
        return None;
    }
    let sharp = crate::geometry_support::primitive_device_box(n, p.matrix)?;
    let mut bounds = sharp.expand(2);
    let scale = p.matrix.max_scale();
    for fx in n.effects.iter().filter(|e| e.visible) {
        if fx.sketch_backdrop
            || fx.gradient_blur.is_some()
            || fx.spread != 0.
            || fx.color_controls.is_some()
            || fx.effective_blend() != "normal"
        {
            return None;
        }
        match fx.kind.as_str() {
            "background-blur" | "inner-shadow" => (),
            "blur" => {
                let weights = radii(fx, scale)?;
                bounds = bounds.expand(weights.into_iter().sum::<u32>() as i32 + 2);
            }
            "shadow" => {
                let weights =
                    effects::gaussian_box_radii(n.text_shadow_radius(fx, scale) / 2.).ok()?;
                let dx = (p.matrix.0[0] * fx.x + p.matrix.0[2] * fx.y) as f32 as f64;
                let dy = (p.matrix.0[1] * fx.x + p.matrix.0[3] * fx.y) as f32 as f64;
                if !dx.is_finite() || !dy.is_finite() || dx.abs().max(dy.abs()) > MAX_LATTICE as f64
                {
                    return None;
                }
                bounds = bounds.union(
                    shift(
                        bounds.expand(weights.into_iter().sum::<u32>() as i32),
                        dx,
                        dy,
                    )
                    .expand(2),
                );
            }
            _ => return None,
        }
    }
    Some(bounds)
}

/// Each input is reconstructed from the solid frame and the supplied painter
/// patch. Keep the original six rounded passes and the original zero domain,
/// while bounding peak simultaneous `result + captured + pass0` pixels so SDR
/// `rgba16float` working allocations stay well inside the 256 MiB GPU budget.
const MAX_TILED_BACKDROP_PASS0_PIXELS: usize = 13_000_000;
const MAX_TILED_BACKDROP_PASS12_PIXELS: usize = 14_200_000;
const MAX_PATCH_GROUP_PIXELS: usize = 589_824;
const MAX_CACHED_BACKDROP_PIXELS: usize = 4_500_000;

fn backdrop_tiles(weights: [u32; 3], domain: Rect, output: Rect) -> Option<Vec<BoxRegion>> {
    let mut pending = vec![output];
    let mut tiles = Vec::new();
    while let Some(r) = pending.pop() {
        if let Some(filter) = box_region(weights, domain, r, domain) {
            let pass0 = filter.axes.first().map_or(0, |a| a.output.pixels());
            let pass1 = filter.axes.get(1).map_or(0, |a| a.output.pixels());
            let pass2 = filter.axes.get(2).map_or(0, |a| a.output.pixels());
            if output.pixels() + pass0 <= MAX_TILED_BACKDROP_PASS0_PIXELS
                && output.pixels() + pass1 + pass2 <= MAX_TILED_BACKDROP_PASS12_PIXELS
            {
                tiles.push(filter);
                continue;
            }
        }
        if tiles.len() + pending.len() >= 63 || r.w.max(r.h) < 2 {
            return None;
        }
        if r.w >= r.h {
            let width = r.w / 2;
            pending.push(Rect::new(r.x + width as i32, r.y, r.w - width, r.h));
            pending.push(Rect::new(r.x, r.y, width, r.h));
        } else {
            let height = r.h / 2;
            pending.push(Rect::new(r.x, r.y + height as i32, r.w, r.h - height));
            pending.push(Rect::new(r.x, r.y, r.w, height));
        }
    }
    Some(tiles)
}

fn partition_patch(patch: Rect, max_pixels: usize) -> Option<Vec<Rect>> {
    let mut pending = vec![patch];
    let mut out = Vec::new();
    while let Some(r) = pending.pop() {
        if r.empty() {
            continue;
        }
        if bounded(r) && r.pixels() <= max_pixels {
            out.push(r);
            continue;
        }
        if out.len() + pending.len() >= 64 || r.w.max(r.h) < 2 {
            return None;
        }
        if r.h > 128 || r.h > r.w {
            let height = r.h / 2;
            pending.push(Rect::new(r.x, r.y + height as i32, r.w, r.h - height));
            pending.push(Rect::new(r.x, r.y, r.w, height));
        } else {
            let width = r.w / 2;
            pending.push(Rect::new(r.x + width as i32, r.y, r.w - width, r.h));
            pending.push(Rect::new(r.x, r.y, width, r.h));
        }
    }
    Some(out)
}

struct Walk<'a> {
    doc: &'a Document,
    prepared: &'a HashMap<String, Prepared>,
    legacy: Rect,
    eager_prefix: bool,
    nodes: HashMap<String, NodeRegion>,
    extra_nodes: Vec<(String, String, Rect)>,
}

impl Walk<'_> {
    fn painted_prefix(
        &self,
        support: Rect,
        uniform: Rect,
        previous: &[String],
        work: &mut usize,
    ) -> Option<Rect> {
        if uniform.intersect(support) != support || previous.len() > *work {
            return None;
        }
        *work -= previous.len();
        let mut patch = Rect::default();
        for id in previous {
            let n = &self.doc.nodes[id];
            if n.visible && n.opacity > 0. {
                let bounds = prior_paint_bounds(n, self.prepared.get(id)?)?;
                patch = patch.union(bounds.intersect(support));
            }
        }
        Some(patch)
    }

    fn build_patch_groups(
        &mut self,
        owner_id: &str,
        patch: Rect,
        previous: &[String],
    ) -> Option<Vec<BackdropPatchGroup>> {
        let mut contributing = Vec::new();
        for id in previous {
            let n = &self.doc.nodes[id];
            if !n.visible || n.opacity == 0. {
                continue;
            }
            let bounds = prior_paint_bounds(n, self.prepared.get(id)?)?.intersect(patch);
            if bounds.empty() {
                continue;
            }
            if n.effects.iter().any(|e| e.visible)
                || !n.background_fills().all(bounded_paint)
                || n.strokes.iter().any(|s| s.visible && s.width > 0.)
            {
                return None;
            }
            contributing.push((id.clone(), bounds));
            if contributing.len() > 16 {
                return None;
            }
        }
        if contributing.is_empty() {
            return None;
        }
        let rects = partition_patch(patch, MAX_PATCH_GROUP_PIXELS)?;
        let mut groups = Vec::new();
        for rect in rects {
            let mut nodes = Vec::new();
            for (orig_id, bounds) in &contributing {
                let sub = bounds.intersect(rect);
                if sub.empty() {
                    continue;
                }
                let syn_id = format!("$bp:{owner_id}:{}", self.extra_nodes.len());
                self.extra_nodes
                    .push((syn_id.clone(), orig_id.clone(), sub));
                nodes.push(syn_id);
            }
            if !nodes.is_empty() {
                groups.push(BackdropPatchGroup { rect, nodes });
            }
        }
        (!groups.is_empty()).then_some(groups)
    }

    fn list(
        &mut self,
        ids: &[String],
        mut demand: Rect,
        parent: Rect,
        uniform: Option<(Rect, &str)>,
    ) -> Option<Rect> {
        // Never turn overlapping backdrop rejection into quadratic prefix scans.
        let mut proof_work = ids.len().saturating_mul(4);
        for (rank, id) in ids.iter().enumerate().rev() {
            let n = &self.doc.nodes[id];
            if !n.visible || n.opacity == 0. {
                continue;
            }
            let Some(p) = self.prepared.get(id) else {
                continue;
            };
            if p.bounds.intersect(demand).empty() {
                continue;
            }
            if let Some(region) = self.node(n, p, demand, uniform, &ids[..rank], &mut proof_work)? {
                if let Some(capture) = &region.backdrop {
                    let input = if !capture.patch_groups.is_empty() {
                        Rect::default()
                    } else if capture.base_color.is_some() {
                        capture.source_patch.unwrap_or_default()
                    } else {
                        capture.filter.input
                    };
                    demand = demand.union(input.intersect(parent));
                }
                if !bounded(demand) {
                    return None;
                }
                self.nodes.insert(id.clone(), region);
            }
        }
        Some(demand)
    }

    fn node(
        &mut self,
        n: &Node,
        p: &Prepared,
        demand: Rect,
        uniform: Option<(Rect, &str)>,
        previous: &[String],
        proof_work: &mut usize,
    ) -> Option<Option<NodeRegion>> {
        // `node_passes_backdrop` containers (Sketch 2026.4.2 groups/frames whose
        // subtree carries a Sketch backdrop, #5149) composite their children
        // straight onto the enclosing target. The renderer therefore samples
        // such a descendant's backdrop from the true through-container
        // composite, so the walk's region proofs stay exact when it descends
        // into these plain containers. Only genuinely self-composited
        // pass-through-blend containers keep refusing the whole plan; a plan
        // refusal here would fall back to the whole-page extent and reject
        // otherwise-admissible high-zoom frames (#5815).
        if n.mask
            || n.passes_backdrop()
            || n.tint_paint().is_some()
            || self.doc.mask_child(n).is_some()
            || !n.background_fills().all(bounded_paint)
            || !n
                .strokes
                .iter()
                .all(|s| !s.visible || bounded_paint(&s.paint))
        {
            return None;
        }
        let domain = self.legacy.intersect(p.bounds);
        let output = demand.intersect(domain);
        if output.empty() {
            return Some(None);
        }
        let visible: Vec<_> = n
            .effects
            .iter()
            .filter(|e| e.visible && !crate::fidelity::sketch_gaussian_identity(self.doc, n, e))
            .collect();
        if !n.render_children().is_empty() {
            if !visible.is_empty() {
                return None;
            }
            let input = self.list(
                n.render_children(),
                output,
                domain,
                solid_frame_interior(n, p),
            )?;
            return bounded(input).then_some(Some(NodeRegion {
                input,
                output,
                effects: Vec::new(),
                backdrop: None,
                omit_shadow: false,
            }));
        }
        let scale = p.matrix.max_scale();
        let omit_shadow = !visible.is_empty()
            && visible.iter().all(|e| e.kind == "shadow")
            && opaque_interior(n, p.matrix, output);
        let mut bounds = p
            .stroke_program_bounds
            .iter()
            .fold(Rect::default(), |a, r| a.union(*r));
        if n.fills.iter().any(|paint| paint.visible) || n.backdrop_effect().is_some() {
            bounds = bounds.union(p.fill_program_bounds);
        }
        bounds = bounds.intersect(domain);
        if bounds.empty() {
            return Some(None);
        }
        let sharp_bounds = bounds.intersect(domain);
        let mut captures = visible
            .iter()
            .copied()
            .filter(|effect| effect.kind == "background-blur");
        let background = captures.next();
        if let Some(effect) = background {
            if captures.next().is_some()
                || effect.gradient_blur.is_some()
                || effect.color_controls.is_some()
            {
                return None;
            }
            // Blended shadows and multiple shadow silhouettes have their own
            // compositing routes. The mixed plan below proves normal isolated
            // foreground stages applied to one constant-radius capture.
            if visible.len() > 1
                && (effect.sketch_backdrop
                    || visible.iter().any(|e| e.effective_blend() != "normal")
                    || visible
                        .iter()
                        .filter(|e| matches!(e.kind.as_str(), "shadow" | "inner-shadow"))
                        .count()
                        > 1)
            {
                return None;
            }
        }
        let mut stages = Vec::new();
        for effect in visible
            .into_iter()
            .filter(|e| !omit_shadow && e.kind != "background-blur")
        {
            if effect.gradient_blur.is_some()
                || effect.spread != 0.
                || !bounded_color(&effect.color)
                || !matches!(
                    effect.kind.as_str(),
                    "blur" | "gaussian-blur" | "shadow" | "inner-shadow"
                )
            {
                return None;
            }
            let sigma = effect.radius * scale;
            let gaussian = (effect.kind == "gaussian-blur")
                .then(|| effects::small_gaussian_reach(sigma))
                .flatten();
            let weights = match gaussian {
                Some(reach) => [reach, 0, 0],
                None if effect.kind == "shadow" => {
                    effects::gaussian_box_radii(n.text_shadow_radius(effect, scale) / 2.).ok()?
                }
                None => radii(effect, scale)?,
            };
            let reach = weights.into_iter().sum::<u32>() as i32;
            let dx = (p.matrix.0[0] * effect.x + p.matrix.0[2] * effect.y) as f32 as f64;
            let dy = (p.matrix.0[1] * effect.x + p.matrix.0[3] * effect.y) as f32 as f64;
            if !dx.is_finite()
                || !dy.is_finite()
                || dx.abs().max(dy.abs()) > f64::from(halo(n, p.matrix))
            {
                return None;
            }
            let filtered = bounds.expand(reach).intersect(domain);
            let next = match effect.kind.as_str() {
                "shadow" => bounds
                    .union(shift(filtered, dx, dy).expand(2))
                    .intersect(domain),
                "inner-shadow" => bounds,
                _ => filtered,
            };
            stages.push((effect, weights, bounds, dx, dy, gaussian.map(|_| sigma)));
            bounds = next;
        }
        let output = output.intersect(bounds);
        if output.empty() {
            return Some(None);
        }
        let mut need = output;
        let mut rgb_need = output;
        let mut effects = Vec::new();
        for (effect, weights, source, dx, dy, small_gaussian_sigma) in stages.into_iter().rev() {
            let shadow = matches!(effect.kind.as_str(), "shadow" | "inner-shadow");
            let filter_output = if shadow {
                shift(need, -dx, -dy).expand(2).intersect(domain)
            } else {
                need
            };
            let filter = box_region(weights, source, filter_output, domain)?;
            let filtered_input = filter.input;
            effects.push(EffectRegion {
                output: need,
                filter,
                small_gaussian_sigma,
            });
            if shadow {
                rgb_need = rgb_need.intersect(source);
                need = need.intersect(source).union(filtered_input);
            } else {
                need = filtered_input;
                rgb_need = filtered_input;
            }
        }
        if need.empty() {
            return Some(None);
        }
        effects.reverse();
        if !bounded(need) {
            return None;
        }
        // The renderer masks the filtered backdrop into the sharp layer
        // before foreground effects. Earlier siblings must supply the whole
        // capture used by those stages, including pixels outside the tile.
        // Shadow/inner-shadow stages blur only the layer's alpha channel; over
        // an opaque uniform base, normal-blended siblings preserve alpha == 1
        // identically across `captured`, so only `rgb_captured` can affect RGB.
        let backdrop = match background {
            Some(effect) => {
                // Sketch captures use their own GPU filter and input footprint.
                let uniform = uniform.filter(|_| !effect.sketch_backdrop);
                let weights = radii(effect, scale)?;
                let reach = weights.into_iter().sum::<u32>() as i32;
                // An empty prefix is free to prove. Scan a nonempty one only
                // when its conservative allocation would exceed the old limit.
                let neighbours = weights.into_iter().filter(|r| *r > 0).count() as i32;
                let support = need.expand(reach + neighbours);
                let captured = support.intersect(domain);
                let rgb_captured = if rgb_need.empty() {
                    Rect::default()
                } else {
                    rgb_need.expand(reach + neighbours).intersect(domain)
                };
                let single_filter = box_region(weights, domain, need, domain);
                let prove = self.eager_prefix
                    || previous.is_empty()
                    || !bounded(demand.union(captured))
                    || single_filter.is_none();
                let before_prefix_extra = self.extra_nodes.len();
                let prefix = uniform
                    .filter(|(solid, _)| prove && solid.intersect(captured) == captured)
                    .and_then(|(solid, color)| {
                        let full_patch = if captured.empty() {
                            Rect::default()
                        } else {
                            self.painted_prefix(captured, solid, previous, proof_work)?
                        };
                        let accepts = |patch: Rect| {
                            (patch.pixels() < captured.pixels() || single_filter.is_none())
                                && bounded(demand.union(patch))
                        };
                        if accepts(full_patch) {
                            return Some((color, full_patch, Vec::new()));
                        }
                        if rgb_captured != captured {
                            let rgb_patch = if rgb_captured.empty() {
                                Rect::default()
                            } else {
                                self.painted_prefix(rgb_captured, solid, previous, proof_work)?
                            };
                            if accepts(rgb_patch) {
                                return Some((color, rgb_patch, Vec::new()));
                            }
                            if single_filter.is_none() && !rgb_patch.empty() && bounded(demand) {
                                let groups = self.build_patch_groups(&n.id, rgb_patch, previous)?;
                                return Some((color, Rect::default(), groups));
                            }
                            return None;
                        }
                        if single_filter.is_none() && !full_patch.empty() && bounded(demand) {
                            let groups = self.build_patch_groups(&n.id, full_patch, previous)?;
                            return Some((color, Rect::default(), groups));
                        }
                        None
                    });
                let identity = || BoxRegion {
                    input: need,
                    output: need,
                    axes: Vec::new(),
                };
                let (filter, base_color, source_patch, patch_groups, tiles, cache_bounds) =
                    match prefix {
                        Some((_, patch, groups))
                            if patch.empty()
                                && groups.is_empty()
                                && captured == support
                                && bounded(demand.union(need)) =>
                        {
                            (identity(), None, None, Vec::new(), Vec::new(), None)
                        }
                        // Earlier paint is read from the actual composited parent.
                        // Outside its complete write bound the source is the same
                        // frame color. Zero taps at the legacy edge still participate.
                        Some((color, patch, groups)) => {
                            let patch = (!patch.empty()).then_some(patch);
                            match single_filter {
                                Some(filter) => (
                                    filter,
                                    Some(color.to_owned()),
                                    patch,
                                    groups,
                                    Vec::new(),
                                    None,
                                ),
                                None => {
                                    let cached = (!sharp_bounds.empty()
                                        && sharp_bounds.pixels() <= MAX_CACHED_BACKDROP_PIXELS
                                        && sharp_bounds.intersect(need) == need
                                        && bounded(demand))
                                    .then(|| {
                                        let (solid, _) = uniform?;
                                        let full_captured = sharp_bounds
                                            .expand(reach + neighbours)
                                            .intersect(domain);
                                        if solid.intersect(full_captured) != full_captured {
                                            return None;
                                        }
                                        let saved_extra = std::mem::take(&mut self.extra_nodes);
                                        self.extra_nodes
                                            .extend_from_slice(&saved_extra[..before_prefix_extra]);
                                        let build = (|| {
                                            let full_patch = if full_captured.empty() {
                                                Rect::default()
                                            } else {
                                                self.painted_prefix(
                                                    full_captured,
                                                    solid,
                                                    previous,
                                                    proof_work,
                                                )?
                                            };
                                            let full_groups = if full_patch.empty() {
                                                Vec::new()
                                            } else {
                                                self.build_patch_groups(
                                                    &n.id, full_patch, previous,
                                                )?
                                            };
                                            let full_tiles =
                                                backdrop_tiles(weights, domain, sharp_bounds)?;
                                            Some((full_groups, full_tiles))
                                        })();
                                        match build {
                                            Some((full_groups, full_tiles)) => {
                                                Some((full_groups, full_tiles))
                                            }
                                            None => {
                                                self.extra_nodes = saved_extra;
                                                None
                                            }
                                        }
                                    })
                                    .flatten();
                                    if let Some((full_groups, full_tiles)) = cached {
                                        (
                                            identity(),
                                            Some(color.to_owned()),
                                            None,
                                            full_groups,
                                            full_tiles,
                                            Some(sharp_bounds),
                                        )
                                    } else {
                                        (
                                            identity(),
                                            Some(color.to_owned()),
                                            patch,
                                            groups,
                                            backdrop_tiles(weights, domain, need)?,
                                            None,
                                        )
                                    }
                                }
                            }
                        }
                        None => (single_filter?, None, None, Vec::new(), Vec::new(), None),
                    };
                Some(BackdropRegion {
                    filter,
                    base_color,
                    source_patch,
                    patch_groups,
                    tiles,
                    cache_bounds,
                })
            }
            None => None,
        };
        Some(Some(NodeRegion {
            input: need,
            output,
            effects,
            backdrop,
            omit_shadow,
        }))
    }
}

pub(super) fn plan(
    doc: &Document,
    roots: &[String],
    viewport: Rect,
    legacy: Rect,
    prepared: &HashMap<String, Prepared>,
    root_background: Option<&str>,
) -> Option<Plan> {
    let root_uniform = root_background.and_then(|color| {
        (bounded_color(color)
            && crate::color::parse(color, crate::color::ColorSpace::Srgb)
                .is_ok_and(|(_, _, alpha)| alpha == 1.))
        .then_some((legacy, color))
    });
    let initial = viewport.expand(2).intersect(legacy);
    for eager_prefix in [false, true] {
        let mut walk = Walk {
            doc,
            prepared,
            legacy,
            eager_prefix,
            nodes: HashMap::new(),
            extra_nodes: Vec::new(),
        };
        if let Some(root) = walk.list(roots, initial, legacy, root_uniform) {
            return Some(Plan {
                root,
                nodes: walk.nodes,
                extra_nodes: walk.extra_nodes,
            });
        }
    }
    None
}

#[cfg(test)]
mod tests;
