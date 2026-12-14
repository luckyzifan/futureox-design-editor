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
    r.pixels() <= MAX_SURFACE_PIXELS
        && r.w.max(r.h) <= 16_384
        && [r.x, r.y, r.right(), r.bottom()]
            .iter()
            .all(|v| i64::from(*v).abs() <= MAX_LATTICE)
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
    crate::color::parse(value, crate::color::ColorSpace::Srgb).is_ok_and(|(space, rgb, alpha)| {
        matches!(
            space,
            crate::color::ColorSpace::Srgb | crate::color::ColorSpace::LinearSrgb
        ) && rgb.iter().all(|v| (0. ..=1.).contains(v))
            && (0. ..=1.).contains(&alpha)
    })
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
            || n.passes_backdrop()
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
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn foreground_shadow_limits_the_six_full_density_boxes_to_the_consumed_tile() {
        let source = json!({"schemaVersion":18,"id":"d","name":"shadow","pages":[{"id":"p","name":"p",
            "background":"#ffffff","children":["title"]}],"nodes":{
            "title":{"id":"title","kind":"group","width":160,"height":64,"blend":"normal","children":["ink"],
                "effects":[{"kind":"shadow","radius":15,"color":"#3264ff","x":0,"y":0,"opacity":0.8}]},
            "ink":{"id":"ink","kind":"ellipse","width":130,"height":25,"blend":"normal",
                "fills":[{"kind":"solid","color":"#ffffff"}]}}});
        let mut engine = crate::Engine::new();
        engine.load_document(&source.to_string()).unwrap();
        let options = json!({"pageId":"p","width":514,"height":514,"rasterProfile":"analytic",
            "view":{"x":0,"y":0,"zoom":64},"gpuViewport":{"x":3200,"y":1550,"w":514,"h":514}});
        assert_eq!(
            engine
                .compile_gpu_request(&options.to_string())
                .err()
                .as_deref(),
            Some("GPU surface budget exceeded")
        );
        let mut requested = options.clone();
        requested["gpuAnalyticRegions"] = json!(true);
        let scene = engine.compile_gpu_request(&requested.to_string()).unwrap();
        let plan = scene.nodes["title"].analytic_region.as_ref().unwrap();
        assert_eq!(plan.effects[0].filter.axes.len(), 6);
        let weights = effects::gaussian_box_radii(480.).unwrap();
        for (step, axis) in plan.effects[0].filter.axes.iter().enumerate() {
            assert_eq!((axis.axis, axis.radius), (step % 2, weights[step / 2]));
        }
        assert!(plan.input.pixels() < MAX_SURFACE_PIXELS);
        assert!(
            plan.effects[0]
                .filter
                .axes
                .iter()
                .all(|s| s.output.pixels() < MAX_SURFACE_PIXELS)
        );
        assert_eq!(scene.output, Some(Rect::new(3200, 1550, 514, 514)));
        let mut shifted = source;
        shifted["nodes"]["title"]["effects"][0]["x"] = json!(0.25);
        engine.load_document(&shifted.to_string()).unwrap();
        assert!(
            engine
                .compile_gpu_request(&requested.to_string())
                .unwrap()
                .nodes["title"]
                .analytic_region
                .is_none()
        );
    }

    #[test]
    fn regional_boxes_preserve_transparent_edges_and_all_six_dependencies() {
        type Pixels = HashMap<(i32, i32), i64>;
        fn points(r: Rect) -> impl Iterator<Item = (i32, i32)> {
            (r.y..r.bottom()).flat_map(move |y| (r.x..r.right()).map(move |x| (x, y)))
        }
        fn box_pass(input: &Pixels, output: Rect, axis: usize, radius: u32) -> Pixels {
            let radius = radius as i32;
            points(output)
                .map(|(x, y)| {
                    let sum = (-radius..=radius)
                        .map(|tap| {
                            let point = if axis == 0 {
                                (x + tap, y)
                            } else {
                                (x, y + tap)
                            };
                            input.get(&point).copied().unwrap_or(0)
                        })
                        .sum();
                    ((x, y), sum)
                })
                .collect()
        }
        let domain = Rect::new(-22, -15, 54, 38);
        let source = Rect::new(-16, -14, 18, 27);
        let output = Rect::new(-22, -15, 6, 9);
        let radii = [2, 3, 4];
        let mut full: Pixels = points(source)
            .map(|(x, y)| ((x, y), i64::from((x * y).rem_euclid(17))))
            .collect();
        let regional = box_region(radii, source, output, domain).unwrap();
        let mut crop: Pixels = points(regional.input).map(|p| (p, full[&p])).collect();
        assert!(regional.input.pixels() < source.pixels());
        assert_eq!(regional.axes.len(), 6);
        for pass in regional.axes {
            full = box_pass(&full, domain, pass.axis, pass.radius);
            crop = box_pass(&crop, pass.output, pass.axis, pass.radius);
        }
        for p in points(output) {
            assert_eq!(full[&p], crop.get(&p).copied().unwrap_or(0));
        }
    }

    #[test]
    fn mixed_backdrop_and_foreground_effects_propagate_the_capture_to_earlier_painters() {
        let background = json!({"kind":"background-blur","radius":12,"color":"#000000"});
        let blur = json!({"kind":"blur","radius":16,"color":"#000000"});
        let shadow = json!({"kind":"shadow","radius":4,"x":1.25,"y":2.125,"color":"#741934"});
        let mut doc = json!({"schemaVersion":20,"id":"d","name":"mixed effects",
        "pages":[{"id":"p","name":"p","background":"#231b39","children":["pattern","frost"]}],
        "nodes":{
            "pattern":{"id":"pattern","kind":"rectangle","width":72,"height":66,
                "transform":[1,0,0,1,-10,-9],"fills":[{"kind":"linear","color":"#ffffff","stops":[
                    {"offset":0,"color":"#2461b9"},{"offset":1,"color":"#a21393"}]}]},
            "frost":{"id":"frost","kind":"ellipse","width":36,"height":28,"opacity":0.84,
                "transform":[1,0,0,1,0.375,-0.125],
                "fills":[{"kind":"solid","color":"#48b372","opacity":0.38}]}
        }});
        let mut engine = crate::Engine::new();
        let viewport = Rect::new(425, 400, 514, 514);
        let mut request = json!({"pageId":"p","width":514,"height":514,
            "view":{"x":0,"y":0,"zoom":32},"rasterProfile":"analytic","gpuViewport":viewport});

        for (effects, stages) in [
            (json!([background, blur]), 1),
            (json!([shadow, background, blur]), 2),
            (json!([blur, background, shadow]), 2),
        ] {
            doc["nodes"]["frost"]["effects"] = effects;
            engine.load_document(&doc.to_string()).unwrap();
            request["gpuAnalyticRegions"] = json!(false);
            assert_eq!(
                engine
                    .compile_gpu_request(&request.to_string())
                    .err()
                    .as_deref(),
                Some("GPU surface budget exceeded")
            );
            request["gpuAnalyticRegions"] = json!(true);
            let scene = engine.compile_gpu_request(&request.to_string()).unwrap();
            assert_eq!(scene.output, Some(viewport));
            let frost = scene.nodes["frost"].analytic_region.as_ref().unwrap();
            let capture = &frost.backdrop.as_ref().unwrap().filter;
            assert_eq!(frost.effects.len(), stages);
            assert_eq!(capture.axes.len(), 6);
            assert_eq!(capture.output, frost.input);
            assert!(capture.output.pixels() > frost.output.pixels());
            assert!(capture.input.pixels() > capture.output.pixels());
            assert_eq!(scene.extent.intersect(capture.input), capture.input);
            let pattern = &scene.nodes["pattern"];
            let painted_capture = capture.input.intersect(pattern.fill.rect);
            assert_eq!(pattern.rect.intersect(painted_capture), painted_capture);
            assert!(painted_capture.pixels() > viewport.pixels());
            assert!(bounded(scene.extent));
            for pass in capture
                .axes
                .iter()
                .chain(frost.effects.iter().flat_map(|fx| &fx.filter.axes))
            {
                assert!(bounded(pass.output));
            }
        }

        for effects in [
            json!([background, background, blur]),
            json!([shadow, shadow, background, blur]),
            json!([background,{"kind":"shadow","radius":12,"color":"#000000","blend":"multiply"},blur]),
        ] {
            doc["nodes"]["frost"]["effects"] = effects;
            engine.load_document(&doc.to_string()).unwrap();
            assert_eq!(
                engine
                    .compile_gpu_request(&request.to_string())
                    .err()
                    .as_deref(),
                Some("GPU surface budget exceeded")
            );
        }
    }

    fn stacked_frost() -> (serde_json::Value, serde_json::Value) {
        let effects = json!([
            {"kind":"shadow","radius":4,"x":1.25,"y":2.125,"color":"#741934","opacity":0.72},
            {"kind":"background-blur","radius":16,"color":"#000000"},
            {"kind":"blur","radius":8,"color":"#000000"}
        ]);
        let frost = |y: f64, h: f64| {
            json!({
                "id": if y > 1060. { "bottom" } else { "top" }, "kind":"rectangle",
                "transform":[1,0,0,1,3672.375,y], "width":38, "height":h,
                "fills":[{"kind":"solid","color":"#2582a6","opacity":0.47}],"effects":effects
            })
        };
        let doc = json!({"schemaVersion":20,"id":"d","name":"stacked frost",
            "pages":[{"id":"p","name":"P","background":"#231b39","children":["board"]}],
            "nodes":{
                "board":{"id":"board","kind":"frame","width":7300,"height":2160,"clip":true,"blend":"normal",
                    "fills":[{"kind":"solid","color":"color(srgb 0.9215686321258545 0.9372549057006836 0.9607843160629272 / 1)"}],
                    "children":["top","bottom"]},
                "top":frost(1019.875,33.), "bottom":frost(1087.875,28.)
            }
        });
        let request = json!({"pageId":"p","width":33,"height":64,"view":{"x":-232855.,"y":-68337.99999999999,"zoom":64.},
            "gpuViewport":{"x":1097,"y":781,"w":33,"h":64},"prepareViewport":{"x":-408,"y":-243,"w":2050,"h":2050},
            "rasterProfile":"analytic","gpuAnalyticRegions":true});
        (doc, request)
    }

    #[test]
    fn overlapping_frost_captures_keep_foreground_order_and_the_original_surface_ceiling() {
        let (doc, request) = stacked_frost();
        let mut engine = crate::Engine::new();
        engine.load_document(&doc.to_string()).unwrap();
        let mut off = request.clone();
        off["gpuAnalyticRegions"] = json!(false);
        assert_eq!(
            engine.compile_gpu_request(&off.to_string()).err().unwrap(),
            "GPU surface budget exceeded"
        );
        let scene = engine.compile_gpu_request(&request.to_string()).unwrap();
        assert!(bounded(scene.extent));
        let top = scene.nodes["top"].analytic_region.as_ref().unwrap();
        let constant = top.backdrop.as_ref().unwrap();
        assert_eq!(
            constant.base_color.as_deref(),
            doc["nodes"]["board"]["fills"][0]["color"].as_str()
        );
        assert!(constant.filter.axes.len() == 6 || !constant.tiles.is_empty());
        assert_eq!(top.effects.len(), 2);
        let bottom = scene.nodes["bottom"].analytic_region.as_ref().unwrap();
        assert_eq!(bottom.effects.len(), 2);
        let lower = bottom.backdrop.as_ref().unwrap();
        assert_eq!(lower.filter.axes.len(), 6);
        assert!(lower.base_color.is_none());

        let mut single_pixel = request.clone();
        single_pixel["width"] = json!(1);
        single_pixel["height"] = json!(1);
        single_pixel["gpuViewport"] = json!({"x":2049,"y":1537,"w":1,"h":1});
        let edge = engine
            .compile_gpu_request(&single_pixel.to_string())
            .unwrap();
        let prior_ink = edge.nodes["bottom"]
            .analytic_region
            .as_ref()
            .unwrap()
            .backdrop
            .as_ref()
            .unwrap();
        assert!(prior_ink.source_patch.is_some_and(|patch| !patch.empty()));
        assert!(prior_ink.tiles.len() > 1);

        let mut single = doc.clone();
        single["nodes"]["board"]["children"] = json!(["top"]);
        single["nodes"].as_object_mut().unwrap().remove("bottom");
        engine.load_document(&single.to_string()).unwrap();
        let mut interior = request.clone();
        interior["width"] = json!(65);
        interior["height"] = json!(65);
        interior["gpuViewport"] = json!({"x":1650,"y":-3540,"w":65,"h":65});
        let control = engine.compile_gpu_request(&interior.to_string()).unwrap();
        let identity = control.nodes["top"]
            .analytic_region
            .as_ref()
            .unwrap()
            .backdrop
            .as_ref()
            .unwrap();
        assert!(identity.filter.axes.is_empty() && identity.base_color.is_none());
        assert_eq!(identity.filter.input, identity.filter.output);

        let mut blocked = doc.clone();
        blocked["nodes"]["board"]["fills"] = json!([{"kind":"linear","color":"#ffffff","stops":[
            {"offset":0,"color":"#ffffff"},{"offset":1,"color":"#000000"}]}]);
        engine.load_document(&blocked.to_string()).unwrap();
        assert_eq!(
            engine
                .compile_gpu_request(&request.to_string())
                .err()
                .unwrap(),
            "GPU surface budget exceeded"
        );

        let mut earlier = doc.clone();
        earlier["nodes"]["ink"] = json!({"id":"ink","kind":"rectangle","width":100,"height":40,
            "transform":[1,0,0,1,3660.,1030.],"fills":[{"kind":"solid","color":"#ee1122"}]});
        earlier["nodes"]["board"]["children"] = json!(["ink", "top", "bottom"]);
        engine.load_document(&earlier.to_string()).unwrap();
        let layered = engine.compile_gpu_request(&request.to_string()).unwrap();
        let top_capture = layered.nodes["top"]
            .analytic_region
            .as_ref()
            .unwrap()
            .backdrop
            .as_ref()
            .unwrap();
        assert!(top_capture.source_patch.is_some_and(|patch| !patch.empty()));
        assert!(top_capture.filter.axes.len() == 6 || !top_capture.tiles.is_empty());

        // An isolated outer frame cannot certify a gradient painted inside a nested frame.
        blocked["nodes"]["outer"] = json!({"id":"outer","kind":"frame","width":7300,"height":2160,"clip":true,"blend":"normal",
            "fills":[{"kind":"solid","color":"#ffffff"}],"children":["board"]});
        blocked["pages"][0]["children"] = json!(["outer"]);
        engine.load_document(&blocked.to_string()).unwrap();
        assert_eq!(
            engine
                .compile_gpu_request(&request.to_string())
                .err()
                .unwrap(),
            "GPU surface budget exceeded"
        );
    }

    #[test]
    fn frame_material_and_earlier_ink_control_the_uniform_backdrop() {
        let (mut doc, mut request) = stacked_frost();
        doc["nodes"]["board"]["children"] = json!(["top"]);
        doc["nodes"].as_object_mut().unwrap().remove("bottom");
        request["width"] = json!(65);
        request["height"] = json!(65);
        request["gpuViewport"] = json!({"x": 1650, "y": -3540, "w": 65, "h": 65});
        let mut engine = crate::Engine::new();
        let mut capture = |doc: &serde_json::Value| {
            engine.load_document(&doc.to_string()).unwrap();
            let scene = engine.compile_gpu_request(&request.to_string()).unwrap();
            let region = scene.nodes["top"].analytic_region.as_ref().unwrap();
            assert_eq!(region.effects.len(), 2);
            region.backdrop.as_ref().unwrap().filter.clone()
        };
        let flat = capture(&doc);
        assert!(flat.axes.is_empty());
        assert_eq!(flat.input, flat.output);

        let mut gradient = doc.clone();
        gradient["nodes"]["board"]["fills"] = json!([{"kind": "linear", "color": "#ffffff",
            "stops": [{"offset": 0, "color": "#ffffff"}, {"offset": 1, "color": "#111111"}]}]);
        assert_eq!(capture(&gradient).axes.len(), 6);

        let mut earlier = doc;
        earlier["nodes"]["ink"] = json!({"id": "ink", "kind": "rectangle", "width": 2, "height": 2,
            "transform": [1, 0, 0, 1, 3671, 1018], "fills": [{"kind": "solid", "color": "#aa2222"}]});
        earlier["nodes"]["board"]["children"] = json!(["ink", "top"]);
        assert_eq!(capture(&earlier).axes.len(), 6);
    }

    #[test]
    fn constant_source_tiles_partition_the_output_and_bound_every_original_pass() {
        let weights = effects::gaussian_box_radii(512.).unwrap();
        let domain = Rect::new(-4096, -4096, 8192, 8192);
        let output = Rect::new(-512, -1536, 4000, 1200);
        assert!(box_region(weights, domain, output, domain).is_none());
        let tiles = backdrop_tiles(weights, domain, output).unwrap();
        assert!(tiles.len() > 1);
        assert_eq!(
            tiles.iter().map(|t| t.output.pixels()).sum::<usize>(),
            output.pixels()
        );
        for (i, t) in tiles.iter().enumerate() {
            assert_eq!(t.output.intersect(output), t.output);
            assert!(bounded(t.input) && t.axes.len() == 6);
            assert!(t.axes.iter().all(|axis| bounded(axis.output)));
            assert!(
                tiles[..i]
                    .iter()
                    .all(|other| t.output.intersect(other.output).empty())
            );
        }
    }

    #[test]
    fn sketch_backdrop_keeps_the_sources_used_by_its_separate_gpu_filter() {
        let (mut doc, mut req) = stacked_frost();
        doc["nodes"]["top"]["effects"] = json!([{"kind":"background-blur", "radius":16,
            "color":"#000000", "sketchBackdrop":true}]);
        doc["nodes"]["bottom"] = json!({"id":"bottom", "kind":"ellipse", "width":3, "height":3,
            "transform":[1,0,0,1,3673.375,1020.875], "fills":[{"kind":"solid","color":"#bdaa66"}],
            "effects":[{"kind":"shadow","radius":12,"x":2,"y":3,"color":"#000000"},
                       {"kind":"blur","radius":12,"color":"#000000"}]});
        req["width"] = json!(17);
        req["height"] = json!(17);
        req["gpuViewport"] = json!({"x":2200,"y":-3000,"w":17,"h":17});
        let mut engine = crate::Engine::new();
        engine.load_document(&doc.to_string()).unwrap();
        let scene = engine.compile_gpu_request(&req.to_string()).unwrap();
        let plan = &scene.nodes["top"]
            .analytic_region
            .as_ref()
            .unwrap()
            .backdrop;
        let wire = serde_json::to_value(plan).unwrap();
        assert_eq!(wire["axes"].as_array().unwrap().len(), 6);
    }

    #[test]
    fn normalized_box_preserves_the_uniform_premultiplied_source() {
        let radii = effects::gaussian_box_radii(512.).unwrap();
        for original in [0., 1., 0.105882355_f32, 0.92156863, 0.9607843] {
            let mut value = original;
            for radius in radii {
                let filter = crate::rational_filter::RationalKernel::uniform_box(radius).unwrap();
                for _ in 0..2 {
                    value = filter
                        .convolve(&vec![value; radius as usize * 2 + 1])
                        .unwrap();
                }
            }
            assert_eq!(value.to_bits(), original.to_bits());
        }
    }

    #[test]
    fn high_zoom_compound_blur_admits_only_bounded_display_surfaces() {
        let doc = json!({"schemaVersion":20,"id":"regional","name":"regional",
        "pages":[{"id":"p","name":"p","background":"#ffffff","children":["shape","frost"]}],
        "nodes":{
            "shape":{"id":"shape","kind":"ellipse","width":20,"height":25,"fills":[{"kind":"solid","color":"#2358ab"}],
                "effects":[{"kind":"shadow","radius":2,"x":0.5,"color":"#000000"},{"kind":"gaussian-blur","radius":10,"color":"#000000"}]},
            "frost":{"id":"frost","kind":"ellipse","width":30,"height":27,"opacity":0.6,
                "effects":[{"kind":"background-blur","radius":2.5,"color":"#000000"}]}
        }});
        let mut engine = crate::Engine::new();
        engine.load_document(&doc.to_string()).unwrap();
        let mut request = json!({"pageId":"p","width":514,"height":514,"view":{"x":0.,"y":0.,"zoom":64.},
            "rasterProfile":"analytic","gpuViewport":{"x":256,"y":300,"w":514,"h":514}});
        assert!(engine.compile_gpu_request(&request.to_string()).is_err());
        request["gpuAnalyticRegions"] = json!(true);
        let scene = engine.compile_gpu_request(&request.to_string()).unwrap();
        let blur = scene.nodes["shape"].analytic_region.as_ref().unwrap();
        let frost = scene.nodes["frost"].analytic_region.as_ref().unwrap();
        assert!(scene.extent.pixels() < MAX_SURFACE_PIXELS);
        assert_eq!(blur.effects.len(), 2);
        assert!(
            blur.effects[1]
                .filter
                .axes
                .iter()
                .all(|pass| bounded(pass.output))
        );
        assert!(
            blur.effects[1]
                .filter
                .axes
                .iter()
                .any(|pass| pass.radius > 512)
        );
        assert!(frost.backdrop.is_some());
        assert_eq!(scene.output, Some(Rect::new(256, 300, 514, 514)));
    }

    #[test]
    fn bare_page_compound_backdrop_at_64x_tiles_against_opaque_page_background() {
        let doc = json!({"schemaVersion":20,"id":"bare-compound","name":"bare-compound",
        "pages":[{"id":"p","name":"p","background":"#f8fafc","children":["under","compound"]}],
        "nodes":{
            "under":{"id":"under","kind":"rectangle","width":72,"height":52,"fills":[{"kind":"solid","color":"#2358ab"}]},
            "compound":{"id":"compound","kind":"rectangle","width":96,"height":64,"radii":[12,12,12,12],
                "fills":[{"kind":"solid","color":"#ffffff","opacity":0.22}],
                "effects":[
                    {"kind":"shadow","radius":4,"x":0,"y":2,"color":"#0f172a","opacity":0.25},
                    {"kind":"background-blur","radius":16,"color":"#000000","opacity":1},
                    {"kind":"blur","radius":8,"color":"#000000","opacity":1}
                ]}
        }});
        let mut engine = crate::Engine::new();
        engine.load_document(&doc.to_string()).unwrap();
        let mut request = json!({"pageId":"p","width":512,"height":512,"view":{"x":0.,"y":0.,"zoom":64.},
            "rasterProfile":"analytic","gpuViewport":{"x":256,"y":256,"w":512,"h":512}});
        assert_eq!(
            engine
                .compile_gpu_request(&request.to_string())
                .err()
                .as_deref(),
            Some("GPU surface budget exceeded")
        );
        request["gpuAnalyticRegions"] = json!(true);
        let scene = engine.compile_gpu_request(&request.to_string()).unwrap();
        assert!(scene.extent.pixels() <= MAX_SURFACE_PIXELS);
        let region = scene.nodes["compound"].analytic_region.as_ref().unwrap();
        let backdrop = region.backdrop.as_ref().unwrap();
        assert_eq!(backdrop.base_color.as_deref(), Some("#f8fafc"));
        assert!(!backdrop.tiles.is_empty());
        assert!(
            backdrop
                .tiles
                .iter()
                .all(|tile| tile.axes.iter().all(|pass| bounded(pass.output)))
        );
        assert_eq!(region.effects.len(), 2);

        let mut transparent = request.clone();
        transparent["transparent"] = json!(true);
        assert_eq!(
            engine
                .compile_gpu_request(&transparent.to_string())
                .err()
                .as_deref(),
            Some("GPU surface budget exceeded")
        );

        // Exact E300/E3000/E20000 Pattern 0 (72x66 linear gradient) + Frost 1 (36x28 compound ellipse)
        // at 3200% (density=64): Pattern 0 covers 100% of `captured` on a center 64x64 subtile, so
        // `patch == captured` fits <= 16,777,216 while `single_filter` needs `backdrop_tiles` (#131).
        let e300_frost = json!({"schemaVersion":20,"id":"e300-frost","name":"e300-frost",
        "pages":[{"id":"p","name":"E300","background":"#231b39","children":["pattern0","frost1"]}],
        "nodes":{
            "pattern0":{"id":"pattern0","kind":"rectangle","transform":[1,0,0,1,-10.,-9.],"width":72,"height":66,
                "fills":[{"kind":"linear","color":"#ffffff","stops":[{"offset":0,"color":"#2461b9"},{"offset":0.45,"color":"#f3ae31"},{"offset":1,"color":"#a21393"}]}]},
            "frost1":{"id":"frost1","kind":"ellipse","transform":[1,0,0,1,0.375,-0.125],"width":36,"height":28,"opacity":0.84,
                "fills":[{"kind":"solid","color":"#48b372","opacity":0.38}],
                "effects":[
                    {"kind":"shadow","radius":4,"x":1.25,"y":2.125,"color":"#741934","opacity":0.72},
                    {"kind":"background-blur","radius":16,"color":"#000000","opacity":0.25},
                    {"kind":"blur","radius":8,"color":"#000000","opacity":0.25}
                ]}
        }});
        engine.load_document(&e300_frost.to_string()).unwrap();
        let center_subtile = json!({"pageId":"p","width":64,"height":64,"view":{"x":-431.,"y":-106.,"zoom":64.},
            "rasterProfile":"analytic","gpuViewport":{"x":713,"y":750,"w":64,"h":64},"gpuAnalyticRegions":true});
        let frost_scene = engine
            .compile_gpu_request(&center_subtile.to_string())
            .unwrap();
        assert!(frost_scene.extent.pixels() <= MAX_SURFACE_PIXELS);
        let frost_backdrop = frost_scene.nodes["frost1"]
            .analytic_region
            .as_ref()
            .unwrap()
            .backdrop
            .as_ref()
            .unwrap();
        assert_eq!(frost_backdrop.base_color.as_deref(), Some("#231b39"));
        assert!(frost_backdrop.source_patch.is_some() || !frost_backdrop.patch_groups.is_empty());
        assert!(frost_backdrop.cache_bounds.is_some());
        assert!(frost_backdrop.tiles.len() > 1);

        // Verify EVERY 64x64 subtile across the entire 2560x1664 DPR=2 Electron viewport compiles <= 16,777,216 pixels,
        // and that center subtiles where Pattern 0 exceeds 16,777,216 pixels emit bounded `patch_groups`.
        let mut used_patch_groups = false;
        for gy in (0..1664).step_by(64) {
            for gx in (0..2560).step_by(64) {
                let mut sub = center_subtile.clone();
                sub["gpuViewport"] = json!({"x": gx, "y": gy, "w": 64, "h": 64});
                let compiled = engine
                    .compile_gpu_request(&sub.to_string())
                    .unwrap_or_else(|e| panic!("subtile ({gx},{gy}) failed: {e}"));
                assert!(compiled.extent.pixels() <= MAX_SURFACE_PIXELS);
                if let Some(node) = compiled.nodes.get("frost1")
                    && let Some(region) = &node.analytic_region
                    && let Some(backdrop) = &region.backdrop
                    && !backdrop.patch_groups.is_empty()
                {
                    used_patch_groups = true;
                    for group in &backdrop.patch_groups {
                        assert!(group.rect.pixels() <= MAX_PATCH_GROUP_PIXELS);
                        for syn_id in &group.nodes {
                            assert!(compiled.nodes.contains_key(syn_id));
                        }
                    }
                }
            }
        }
        assert!(used_patch_groups);
    }

    #[test]
    fn moderate_halo_below_16m_cap_at_3200_zoom_shrinks_to_bounded_analytic_regions() {
        let leaf_doc = json!({"schemaVersion":20,"id":"d-leaf","name":"3200 cliff leaf",
        "pages":[{"id":"p","name":"p","background":"#ffffff","children":["card"]}],
        "nodes":{
            "card":{"id":"card","kind":"rectangle","width":80,"height":60,
                "fills":[{"kind":"solid","color":"#2358ab"}],
                "effects":[{"kind":"shadow","radius":10,"x":0,"y":0,"color":"#000000","opacity":0.5}]}
        }});
        let mut engine = crate::Engine::new();
        engine.load_document(&leaf_doc.to_string()).unwrap();
        let viewport = Rect::new(400, 300, 514, 514);
        let mut request = json!({"pageId":"p","width":514,"height":514,"view":{"x":0.,"y":0.,"zoom":64.},
            "rasterProfile":"analytic","gpuViewport":viewport,"gpuAnalyticRegions":false});
        let legacy = engine.compile_gpu_request(&request.to_string()).unwrap();
        assert!(legacy.extent.pixels() > 4_000_000 && legacy.extent.pixels() < MAX_SURFACE_PIXELS);
        assert!(legacy.nodes["card"].analytic_region.is_none());

        request["gpuAnalyticRegions"] = json!(true);
        let regional = engine.compile_gpu_request(&request.to_string()).unwrap();
        assert_eq!(regional.extent, viewport.expand(2));
        assert!(regional.nodes["card"].analytic_region.is_some());

        let group_doc = json!({"schemaVersion":20,"id":"d-group","name":"3200 cliff group",
        "pages":[{"id":"p","name":"p","background":"#ffffff","children":["title"]}],
        "nodes":{
            "title":{"id":"title","kind":"group","width":120,"height":60,"blend":"normal","children":["ink"],
                "effects":[{"kind":"shadow","radius":10,"x":0,"y":0,"color":"#3264ff","opacity":0.8}]},
            "ink":{"id":"ink","kind":"ellipse","width":90,"height":30,"blend":"normal",
                "fills":[{"kind":"solid","color":"#112233"}]}
        }});
        engine.load_document(&group_doc.to_string()).unwrap();
        request["gpuAnalyticRegions"] = json!(false);
        let legacy_group = engine.compile_gpu_request(&request.to_string()).unwrap();
        assert!(
            legacy_group.extent.pixels() > 4_000_000
                && legacy_group.extent.pixels() < MAX_SURFACE_PIXELS
        );

        request["gpuAnalyticRegions"] = json!(true);
        let regional_group = engine.compile_gpu_request(&request.to_string()).unwrap();
        assert_eq!(regional_group.extent, viewport.expand(2));
        assert!(regional_group.nodes["title"].analytic_region.is_some());
    }

    #[test]
    fn retina_200_zoom_with_backdrop_blur_and_large_shadow_halo_shrinks_via_analytic_regions() {
        let doc = json!({"schemaVersion":20,"id":"d-200-mixed","name":"200 mixed backdrop + shadow",
        "pages":[{"id":"p","name":"p","background":"#ffffff","children":["bg_card","frost"]}],
        "nodes":{
            "bg_card":{"id":"bg_card","kind":"rectangle","width":400,"height":400,
                "fills":[{"kind":"solid","color":"#2255aa"}],
                "effects":[{"kind":"shadow","radius":120,"x":0,"y":0,"color":"#000000","opacity":0.5}]},
            "frost":{"id":"frost","kind":"rectangle","width":200,"height":200,
                "transform":[1.,0.,0.,1.,40.,40.],
                "fills":[{"kind":"solid","color":"#ffffff","opacity":0.2}],
                "effects":[{"kind":"background-blur","radius":12,"color":"#000000","sketchBackdrop":true}]}
        }});
        let mut engine = crate::Engine::new();
        engine.load_document(&doc.to_string()).unwrap();
        let viewport = Rect::new(200, 200, 514, 514);
        let mut request = json!({"pageId":"p","width":514,"height":514,"view":{"x":0.,"y":0.,"zoom":4.},
            "rasterProfile":"analytic","gpuViewport":viewport,"gpuAnalyticRegions":false});
        let legacy = engine.compile_gpu_request(&request.to_string()).unwrap();
        assert!(
            legacy.extent.pixels() > 4_194_304,
            "expected >4M px legacy extent, got {}",
            legacy.extent.pixels()
        );
        request["gpuAnalyticRegions"] = json!(true);
        let regional = engine.compile_gpu_request(&request.to_string()).unwrap();
        assert!(
            regional.extent.pixels() < 1_000_000
                && regional.extent.pixels() * 4 < legacy.extent.pixels(),
            "expected bounded analytic extent, got {} vs legacy {}",
            regional.extent.pixels(),
            legacy.extent.pixels()
        );
        assert!(regional.nodes["bg_card"].analytic_region.is_some());
        assert!(regional.nodes["frost"].analytic_region.is_some());
    }

    /// `111.sketch` shape: nested groups, a 54.66×33 ellipse with an inner
    /// shadow (`radius = 120`), a text run and a small outline. 200% on a
    /// Retina display is device zoom 4.
    #[test]
    fn retina_200_inner_shadow_extent_fits_the_default_working_set() {
        let doc = json!({"schemaVersion":20,"id":"d","name":"111-2",
        "pages":[{"id":"p","name":"111-2","background":"#ffffff","children":["outer"]}],
        "nodes":{
            "outer":{"id":"outer","kind":"group","name":"编组 14备份 6","width":400,"height":240,"children":["inner"]},
            "inner":{"id":"inner","kind":"group","name":"编组 13","width":220,"height":120,"children":["ellipse","label","outline"]},
            "ellipse":{"id":"ellipse","kind":"ellipse","name":"椭圆形","width":54.66,"height":33,
                "fills":[{"kind":"solid","color":"#2358ab"}],
                "effects":[{"kind":"inner-shadow","radius":120,"x":0,"y":4,"color":"#1a1a1a","opacity":0.55}]},
            "label":{"id":"label","kind":"text","text":"111-2","fontSize":14,"width":72,"height":18,
                "transform":[1,0,0,1,70,0],"fills":[{"kind":"solid","color":"#111111"}]},
            "outline":{"id":"outline","kind":"rectangle","width":18,"height":10,
                "transform":[1,0,0,1,80,36],
                "strokes":[{"width":1,"paint":{"kind":"solid","color":"#111111"}}]}
        }});
        let mut engine = crate::Engine::new();
        let font = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../frontend/design-client/public/fonts/NotoSansSC.ttf"
        ))
        .unwrap();
        engine.load_font(&font).unwrap();
        engine.load_document(&doc.to_string()).unwrap();
        let frame = |zoom: f64, width: u32, height: u32| {
            json!({"pageId":"p","width":width,"height":height,"rasterProfile":"analytic",
                "view":{"x": width as f64 / 2. - 27.33 * zoom, "y": height as f64 / 2. - 16.5 * zoom, "zoom": zoom}})
        };
        let mild = engine
            .compile_gpu_request(&frame(4., 800, 600).to_string())
            .unwrap();
        let harsh = engine
            .compile_gpu_request(&frame(4., 2400, 1500).to_string())
            .unwrap();
        let low = engine
            .compile_gpu_request(&frame(1., 2400, 1500).to_string())
            .unwrap();
        let limit = (1024u64 * 1024 * 1024) / (5 * 16);
        assert!(
            mild.extent.w > 800,
            "a mild halo still uses the uniform extent, got {}x{}",
            mild.extent.w,
            mild.extent.h
        );
        assert!(
            (harsh.extent.pixels() as u64) <= limit,
            "200% extent {} px",
            harsh.extent.pixels()
        );
        assert!(
            harsh.extent.w < 3200 && harsh.extent.h < 2400,
            "200% kept a uniform halo {}x{}",
            harsh.extent.w,
            harsh.extent.h
        );
        assert!(harsh.extent.w >= 2400 && harsh.extent.h >= 1500);
        let ellipse = &harsh.nodes["ellipse"];
        assert!(
            ellipse.rect.w > 1000 && ellipse.rect.h > 800,
            "inner-shadow support {:?} was clipped",
            ellipse.rect
        );
        assert!(low.extent.w > 2400, "50% stays on the uniform extent");
        assert!((low.extent.pixels() as u64) <= limit);
        let tile = json!({"pageId":"p","width":514,"height":514,"rasterProfile":"analytic",
            "view":{"x":257. - 27.33 * 4.,"y":257. - 16.5 * 4.,"zoom":4.},
            "gpuViewport":{"x":0,"y":0,"w":514,"h":514}});
        let tiled = engine.compile_gpu_request(&tile.to_string()).unwrap();
        assert!((tiled.extent.pixels() as u64) <= limit);
    }

    #[test]
    fn retina_200_inner_shadow_does_not_inflate_sibling_image_or_gradient_past_64mib() {
        for (managed, profile) in [
            (false, "analytic"),
            (false, "figmaSubpixel"),
            (true, "figmaSubpixel"),
        ] {
            let mut doc = json!({"schemaVersion":20,"id":"d-img","name":"111-2-sampled",
            "pages":[{"id":"p","name":"111-2","background":"#ffffff","children":["bg_img","bg_grad","outer"]}],
            "nodes":{
                "bg_img":{"id":"bg_img","kind":"rectangle","width":1000,"height":800,
                    "transform":[0.9961946980917455,0.08715574274765817,-0.08715574274765817,0.9961946980917455,-200,-160],
                    "fills":[{"kind":"image","color":"#ffffff","fit":"cover","image":"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg=="}]},
                "bg_grad":{"id":"bg_grad","kind":"rectangle","width":1000,"height":800,
                    "transform":[1,0,0,1,-200,-160],
                    "fills":[{"kind":"radial","color":"#ffffff","stops":[{"offset":0,"color":"#224488"},{"offset":1,"color":"#ddeeff"}]}]},
                "outer":{"id":"outer","kind":"group","width":400,"height":240,"children":["ellipse"]},
                "ellipse":{"id":"ellipse","kind":"ellipse","width":54.66,"height":33,
                    "fills":[{"kind":"solid","color":"#2358ab"}],
                    "effects":[{"kind":"inner-shadow","radius":120,"x":0,"y":4,"color":"#1a1a1a","opacity":0.55}]}
            }});
            if managed {
                doc["colorManagement"] =
                    serde_json::to_value(crate::color::ColorSettings::default()).unwrap();
            }
            let mut engine = crate::Engine::new();
            engine.load_document(&doc.to_string()).unwrap();
            let req = json!({
                "pageId": "p",
                "width": 2400,
                "height": 1500,
                "rasterProfile": profile,
                "view": { "x": 1200. - 27.33 * 4., "y": 750. - 16.5 * 4., "zoom": 4. }
            });
            let scene = engine.compile_gpu_request(&req.to_string()).unwrap();
            let img = &scene.nodes["bg_img"];
            let grad = &scene.nodes["bg_grad"];
            let ellipse = &scene.nodes["ellipse"];
            assert!(
                img.rect.pixels() <= 4_194_304,
                "managed={managed} profile={profile}: bg_img rect {:?} ({} px) exceeded 64 MiB sampling cap",
                img.rect,
                img.rect.pixels()
            );
            assert!(
                grad.rect.pixels() <= 4_194_304,
                "managed={managed} profile={profile}: bg_grad rect {:?} ({} px) exceeded 64 MiB parameter cap",
                grad.rect,
                grad.rect.pixels()
            );
            let sample = (profile != "analytic").then_some(0);
            crate::paint::image_sampling_grid(
                img.rect,
                img.matrix,
                img.size,
                [1, 1],
                &img.fills[0],
                sample,
            )
            .expect("GPU image sampling grid must stay within 64 MiB");
            crate::paint::gradient_sampling_grid(
                grad.rect,
                grad.matrix,
                grad.size,
                &grad.fills[0],
                sample,
            )
            .expect("GPU gradient parameter grid must stay within 64 MiB");
            assert!(
                ellipse.rect.w > 1000 && ellipse.rect.h > 800,
                "inner-shadow support {:?} was clipped",
                ellipse.rect
            );
        }
    }
}
