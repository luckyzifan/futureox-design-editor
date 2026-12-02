//! Exact device regions for isolated SDR analytic painters. The original
//! scene extent remains the logical zero boundary of every filter pass.
use super::{halo, opaque_interior};
use crate::{effects, geometry_snapshot::Prepared, math::Rect, scene::{Document, Effect, Node}};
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
    pub backdrop: Option<BoxRegion>,
}

pub(super) struct Plan {
    pub root: Rect,
    pub nodes: HashMap<String, NodeRegion>,
}

fn bounded(r: Rect) -> bool {
    r.pixels() <= MAX_SURFACE_PIXELS && r.w.max(r.h) <= 16_384 && [r.x, r.y, r.right(), r.bottom()].iter()
        .all(|v| i64::from(*v).abs() <= MAX_LATTICE)
}

fn expand_axis(r: Rect, radius: i32, axis: usize) -> Rect {
    if r.empty() { return r; }
    if axis == 0 { Rect::new(r.x - radius, r.y, r.w + 2 * radius as u32, r.h) }
    else { Rect::new(r.x, r.y - radius, r.w, r.h + 2 * radius as u32) }
}

fn box_region(radii: [u32; 3], source: Rect, output: Rect, domain: Rect) -> Option<BoxRegion> {
    if !bounded(output) { return None; }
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
        if need.empty() { break; }
        if !bounded(need) { return None; }
        axes.push(BoxAxis { output: need, radius, axis });
        // Box pass centres are integer-aligned. Keep the adjacent sample
        // too, including the original zero boundary at the legacy extent.
        need = expand_axis(need, radius as i32 + 1, axis).intersect(input);
    }
    axes.reverse();
    bounded(need).then_some(BoxRegion { input: need, output, axes })
}

fn radii(effect: &Effect, scale: f64) -> Option<[u32; 3]> {
    let sigma = effect.radius * scale;
    if effect.kind == "gaussian-blur" { effects::gaussian_box_radii_region(sigma).ok() }
    else { effects::gaussian_box_radii(sigma / 2.).ok() }
}

fn shift(r: Rect, x: f64, y: f64) -> Rect {
    if r.empty() { return r; }
    let left = r.x + x.floor() as i32;
    let top = r.y + y.floor() as i32;
    Rect::new(left, top, r.w + (x.ceil() - x.floor()) as u32, r.h + (y.ceil() - y.floor()) as u32)
}

fn bounded_color(value: &str) -> bool {
    crate::color::parse(value, crate::color::ColorSpace::Srgb).is_ok_and(|(space, rgb, alpha)| {
        matches!(space, crate::color::ColorSpace::Srgb | crate::color::ColorSpace::LinearSrgb)
            && rgb.iter().all(|v| (0. ..=1.).contains(v)) && (0. ..=1.).contains(&alpha)
    })
}

fn bounded_paint(paint: &crate::scene::Paint) -> bool {
    !paint.visible || paint.blend == "normal" && bounded_color(&paint.color) && match paint.kind.as_str() {
        "solid" => true,
        "linear" => paint.stops.iter().all(|stop| bounded_color(&stop.color)),
        _ => false,
    }
}

/// Local demand for a single outer shadow in a foreground-only tile. Styled
/// text is a group of filled outlines in the prepared document. Its coverage
/// is known without treating the whole effect halo as painted glyphs.
pub(super) fn solid_shadow(
    doc: &Document, node: &Node, prepared: &HashMap<String, Prepared>, requested: Rect, domain: Rect,
) -> Option<NodeRegion> {
    let mut effects = node.effects.iter().filter(|effect| effect.visible);
    let effect = effects.next()?;
    if effect.kind != "shadow" || effects.next().is_some() || effect.spread != 0. ||
        effect.x != 0. || effect.y != 0. || effect.gradient_blur.is_some() || !bounded_color(&effect.color) ||
        node.render_children().len() > 64 || doc.mask_child(node).is_some() { return None; }
    let p = prepared.get(&node.id)?;
    let sigma = effect.radius * p.matrix.max_scale() / 2.;
    if !(32. ..=512.).contains(&sigma) { return None; }
    let support = |n: &Node| -> Option<Rect> {
        if n.mask || n.clip || n.passes_backdrop() || n.tint_paint().is_some() || n.composite_blend() != "normal" ||
            n.strokes.iter().any(|stroke| stroke.visible && stroke.width > 0.) ||
            n.background_fills().any(|paint| paint.visible && (paint.kind != "solid" || !bounded_paint(paint))) { return None; }
        if n.background_fills().any(|paint| paint.visible) {
            Some(prepared.get(&n.id)?.fill_program_bounds)
        } else { Some(Rect::default()) }
    };
    let mut sharp = support(node)?;
    for id in node.render_children() {
        let child = doc.nodes.get(id)?;
        if !child.visible { continue; }
        if !child.render_children().is_empty() || child.effects.iter().any(|effect| effect.visible) { return None; }
        sharp = sharp.union(support(child)?);
    }
    if sharp.empty() { return None; }
    // All six existing H/V rounding boundaries and the original logical
    // transparent boundary survive each crop. Retain bilinear neighbours
    // for the final sharp/shadow composite as well as each filter read.
    let output = requested.expand(2).intersect(domain);
    let sharp = sharp.expand(2).intersect(domain);
    if output.empty() || sharp.empty() { return None; }
    let filter = box_region(effects::gaussian_box_radii(sigma).ok()?, sharp, output.expand(2).intersect(domain), domain)?;
    let input = output.union(filter.input);
    if !bounded(input) { return None; }
    Some(NodeRegion { input, output, effects: vec![EffectRegion {output, filter, small_gaussian_sigma: None}], backdrop: None, omit_shadow: false })
}

/// Interior where an isolated frame contributes the same opaque color at every
/// texel before its children paint. Equal samples are a fixed point of each
/// correctly rounded normalized box pass.
fn solid_frame_interior(n: &Node, p: &Prepared) -> Option<Rect> {
    if n.kind != "frame" || !n.clip || n.opacity != 1. || n.blend != "normal" || n.mask ||
        n.boolean_operation.is_some() || n.spatial.is_some() || n.repeat.is_some() || n.corner_radius != 0. ||
        n.radii.iter().any(|r| *r != 0.) || n.smoothing != 0. ||
        p.matrix.0[1] != 0. || p.matrix.0[2] != 0. ||
        n.effects.iter().any(|e| e.visible) || n.strokes.iter().any(|s| s.visible && s.width > 0.) {
        return None;
    }
    let mut paints = n.background_fills().filter(|p| p.visible);
    let color = paints.next()?;
    if paints.next().is_some() || color.kind != "solid" || color.opacity != 1. || color.blend != "normal" ||
        !crate::color::parse(&color.color, crate::color::ColorSpace::Srgb)
            .is_ok_and(|(_, _, alpha)| alpha == 1.) {
        return None;
    }
    // Use the full primitive hull rather than a geometry program cropped to
    // this tile. Exclude silhouette cells that can contain partial coverage.
    Some(crate::geometry_support::primitive_device_box(n, p.matrix)?.expand(-2))
}

struct Walk<'a> {
    doc: &'a Document,
    prepared: &'a HashMap<String, Prepared>,
    legacy: Rect,
    nodes: HashMap<String, NodeRegion>,
}

impl Walk<'_> {
    fn list(&mut self, ids: &[String], mut demand: Rect, parent: Rect, uniform: Option<Rect>) -> Option<Rect> {
        for (rank, id) in ids.iter().enumerate().rev() {
            let n = &self.doc.nodes[id];
            if !n.visible || n.opacity == 0. { continue; }
            let Some(p) = self.prepared.get(id) else { continue; };
            if p.bounds.intersect(demand).empty() { continue; }
            if let Some(region) = self.node(n, p, demand, uniform.filter(|_| rank == 0))? {
                if let Some(capture) = &region.backdrop { demand = demand.union(capture.input.intersect(parent)); }
                if !bounded(demand) { return None; }
                self.nodes.insert(id.clone(), region);
            }
        }
        Some(demand)
    }

    fn node(&mut self, n: &Node, p: &Prepared, demand: Rect, uniform: Option<Rect>) -> Option<Option<NodeRegion>> {
        if n.mask || n.passes_backdrop() || n.tint_paint().is_some() || self.doc.mask_child(n).is_some()
            || !n.background_fills().all(bounded_paint)
            || !n.strokes.iter().all(|s| !s.visible || bounded_paint(&s.paint)) { return None; }
        let domain = self.legacy.intersect(p.bounds);
        let output = demand.intersect(domain);
        if output.empty() { return Some(None); }
        let visible: Vec<_> = n.effects.iter().filter(|e| e.visible).collect();
        if !n.render_children().is_empty() {
            if !visible.is_empty() { return None; }
            let input = self.list(n.render_children(), output, domain, solid_frame_interior(n, p))?;
            return bounded(input).then_some(Some(NodeRegion {
                input, output, effects: Vec::new(), backdrop: None, omit_shadow: false,
            }));
        }
        let scale = p.matrix.max_scale();
        let omit_shadow = !visible.is_empty() && visible.iter().all(|e| e.kind == "shadow")
            && opaque_interior(n, p.matrix, output);
        let mut bounds = p.stroke_program_bounds.iter().fold(Rect::default(), |a, r| a.union(*r));
        if n.fills.iter().any(|paint| paint.visible) || n.backdrop_effect().is_some() {
            bounds = bounds.union(p.fill_program_bounds);
        }
        bounds = bounds.intersect(domain);
        if bounds.empty() { return Some(None); }
        let mut captures = visible.iter().copied().filter(|effect| effect.kind == "background-blur");
        let background = captures.next();
        if let Some(effect) = background {
            if captures.next().is_some() || effect.gradient_blur.is_some() || effect.color_controls.is_some() { return None; }
            // Blended shadows and multiple shadow silhouettes have their own
            // compositing routes. The mixed plan below proves normal isolated
            // foreground stages applied to one constant-radius capture.
            if visible.len() > 1 && (effect.sketch_backdrop || visible.iter().any(|e| e.effective_blend() != "normal") ||
                visible.iter().filter(|e| matches!(e.kind.as_str(), "shadow" | "inner-shadow")).count() > 1) {
                return None;
            }
        }
        let mut stages = Vec::new();
        for effect in visible.into_iter().filter(|e| !omit_shadow && e.kind != "background-blur") {
            if effect.gradient_blur.is_some() || effect.spread != 0. || !bounded_color(&effect.color)
                || !matches!(effect.kind.as_str(), "blur" | "gaussian-blur" | "shadow" | "inner-shadow") { return None; }
            let sigma = effect.radius * scale;
            let gaussian = (effect.kind == "gaussian-blur").then(|| effects::small_gaussian_reach(sigma)).flatten();
            let weights = match gaussian {
                Some(reach) => [reach, 0, 0],
                None if effect.kind == "shadow" => effects::gaussian_box_radii(n.text_shadow_radius(effect, scale) / 2.).ok()?,
                None => radii(effect, scale)?,
            };
            let reach = weights.into_iter().sum::<u32>() as i32;
            let dx = (p.matrix.0[0] * effect.x + p.matrix.0[2] * effect.y) as f32 as f64;
            let dy = (p.matrix.0[1] * effect.x + p.matrix.0[3] * effect.y) as f32 as f64;
            if !dx.is_finite() || !dy.is_finite() || dx.abs().max(dy.abs()) > f64::from(halo(n, p.matrix)) { return None; }
            let filtered = bounds.expand(reach).intersect(domain);
            let next = match effect.kind.as_str() {
                "shadow" => bounds.union(shift(filtered, dx, dy).expand(2)).intersect(domain),
                "inner-shadow" => bounds,
                _ => filtered,
            };
            stages.push((effect, weights, bounds, dx, dy, gaussian.map(|_| sigma)));
            bounds = next;
        }
        let output = output.intersect(bounds);
        if output.empty() { return Some(None); }
        let mut need = output;
        let mut effects = Vec::new();
        for (effect, weights, source, dx, dy, small_gaussian_sigma) in stages.into_iter().rev() {
            let shadow = matches!(effect.kind.as_str(), "shadow" | "inner-shadow");
            let filter_output = if shadow { shift(need, -dx, -dy).expand(2).intersect(domain) } else { need };
            let filter = box_region(weights, source, filter_output, domain)?;
            let filtered_input = filter.input;
            effects.push(EffectRegion { output: need, filter, small_gaussian_sigma });
            need = if shadow { need.intersect(source).union(filtered_input) } else { filtered_input };
        }
        if need.empty() { return Some(None); }
        effects.reverse();
        if !bounded(need) { return None; }
        // The renderer masks the filtered backdrop into the sharp layer
        // before foreground effects. Earlier siblings must supply the whole
        // capture used by those stages, including pixels outside the tile.
        let backdrop = match background {
            Some(effect) => {
                // Sketch captures use their own GPU filter and input footprint.
                let uniform = uniform.filter(|_| !effect.sketch_backdrop);
                let weights = radii(effect, scale)?;
                let reach = weights.into_iter().filter(|r| *r > 0).map(|r| r + 1).sum::<u32>();
                let support = need.expand(reach as i32);
                // Include the adjacent sample of all six passes and the original
                // logical zero boundary, even where a bilinear weight is zero.
                if domain.intersect(support) == support && uniform.is_some_and(|r| r.intersect(support) == support) {
                    Some(BoxRegion { input: need, output: need, axes: Vec::new() })
                } else {
                    Some(box_region(weights, domain, need, domain)?)
                }
            },
            None => None,
        };
        Some(Some(NodeRegion { input: need, output, effects, backdrop, omit_shadow }))
    }
}

pub(super) fn plan(doc: &Document, roots: &[String], viewport: Rect, legacy: Rect,
    prepared: &HashMap<String, Prepared>) -> Option<Plan> {
    let mut walk = Walk { doc, prepared, legacy, nodes: HashMap::new() };
    let root = walk.list(roots, viewport.expand(2).intersect(legacy), legacy, None)?;
    Some(Plan { root, nodes: walk.nodes })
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
        assert_eq!(engine.compile_gpu_request(&options.to_string()).err().as_deref(), Some("GPU surface budget exceeded"));
        let mut requested = options.clone();
        requested["gpuAnalyticRegions"] = json!(true);
        let scene = engine.compile_gpu_request(&requested.to_string()).unwrap();
        let plan = scene.nodes["title"].analytic_region.as_ref().unwrap();
        assert_eq!(plan.effects[0].filter.axes.len(), 6);
        let weights = effects::gaussian_box_radii(480.).unwrap();
        for (step, axis) in plan.effects[0].filter.axes.iter().enumerate() {
            assert_eq!((axis.axis, axis.radius), (step % 2, weights[step/2]));
        }
        assert!(plan.input.pixels() < MAX_SURFACE_PIXELS);
        assert!(plan.effects[0].filter.axes.iter().all(|s| s.output.pixels() < MAX_SURFACE_PIXELS));
        assert_eq!(scene.output, Some(Rect::new(3200,1550,514,514)));
        let mut shifted = source;
        shifted["nodes"]["title"]["effects"][0]["x"] = json!(0.25);
        engine.load_document(&shifted.to_string()).unwrap();
        assert!(engine.compile_gpu_request(&requested.to_string()).unwrap().nodes["title"].analytic_region.is_none());
    }

    #[test]
    fn regional_boxes_preserve_transparent_edges_and_all_six_dependencies() {
        type Pixels = HashMap<(i32, i32), i64>;
        fn points(r: Rect) -> impl Iterator<Item = (i32, i32)> {
            (r.y..r.bottom()).flat_map(move |y| (r.x..r.right()).map(move |x| (x, y)))
        }
        fn box_pass(input: &Pixels, output: Rect, axis: usize, radius: u32) -> Pixels {
            let radius = radius as i32;
            points(output).map(|(x, y)| {
                let sum = (-radius..=radius).map(|tap| {
                    let point = if axis == 0 { (x + tap, y) } else { (x, y + tap) };
                    input.get(&point).copied().unwrap_or(0)
                }).sum();
                ((x, y), sum)
            }).collect()
        }
        let domain = Rect::new(-22, -15, 54, 38);
        let source = Rect::new(-16, -14, 18, 27);
        let output = Rect::new(-22, -15, 6, 9);
        let radii = [2, 3, 4];
        let mut full: Pixels = points(source).map(|(x, y)| ((x, y), i64::from((x * y).rem_euclid(17)))).collect();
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
        let viewport = Rect::new(425,400,514,514);
        let mut request = json!({"pageId":"p","width":514,"height":514,
            "view":{"x":0,"y":0,"zoom":32},"rasterProfile":"analytic","gpuViewport":viewport});

        for (effects, stages) in [(json!([background,blur]),1),
            (json!([shadow,background,blur]),2), (json!([blur,background,shadow]),2)] {
            doc["nodes"]["frost"]["effects"] = effects;
            engine.load_document(&doc.to_string()).unwrap();
            request["gpuAnalyticRegions"] = json!(false);
            assert_eq!(engine.compile_gpu_request(&request.to_string()).err().as_deref(), Some("GPU surface budget exceeded"));
            request["gpuAnalyticRegions"] = json!(true);
            let scene = engine.compile_gpu_request(&request.to_string()).unwrap();
            assert_eq!(scene.output, Some(viewport));
            let frost = scene.nodes["frost"].analytic_region.as_ref().unwrap();
            let capture = frost.backdrop.as_ref().unwrap();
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
            for pass in capture.axes.iter().chain(frost.effects.iter().flat_map(|fx| &fx.filter.axes)) {
                assert!(bounded(pass.output));
            }
        }

        for effects in [json!([background,background,blur]),json!([shadow,shadow,background,blur]),
            json!([background,{"kind":"shadow","radius":12,"color":"#000000","blend":"multiply"},blur])] {
            doc["nodes"]["frost"]["effects"] = effects;
            engine.load_document(&doc.to_string()).unwrap();
            assert_eq!(engine.compile_gpu_request(&request.to_string()).err().as_deref(), Some("GPU surface budget exceeded"));
        }
    }

    fn stacked_frost() -> (serde_json::Value, serde_json::Value) {
        let effects = json!([
            {"kind":"shadow","radius":4,"x":1.25,"y":2.125,"color":"#741934","opacity":0.72},
            {"kind":"background-blur","radius":16,"color":"#000000"},
            {"kind":"blur","radius":8,"color":"#000000"}
        ]);
        let frost = |y: f64, h: f64| json!({
            "id": if y > 1060. { "bottom" } else { "top" }, "kind":"rectangle",
            "transform":[1,0,0,1,3672.375,y], "width":38, "height":h,
            "fills":[{"kind":"solid","color":"#2582a6","opacity":0.47}],"effects":effects
        });
        let doc = json!({"schemaVersion":20,"id":"d","name":"stacked frost",
            "pages":[{"id":"p","name":"P","background":"#231b39","children":["board"]}],
            "nodes":{
                "board":{"id":"board","kind":"frame","width":7300,"height":2160,"clip":true,"blend":"normal",
                    "fills":[{"kind":"solid","color":"color(srgb 0.9215686321258545 0.9372549057006836 0.9607843160629272 / 1)"}],
                    "children":["top","bottom"]},
                "top":frost(1019.875,33.), "bottom":frost(1087.875,28.)
            }
        });
        let request=json!({"pageId":"p","width":33,"height":64,"view":{"x":-232855.,"y":-68337.99999999999,"zoom":64.},
            "gpuViewport":{"x":1097,"y":781,"w":33,"h":64},"prepareViewport":{"x":-408,"y":-243,"w":2050,"h":2050},
            "rasterProfile":"analytic","gpuAnalyticRegions":true});
        (doc, request)
    }

    #[test]
    fn only_the_first_backdrop_inside_a_solid_frame_skips_the_normalized_passes() {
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
            region.backdrop.as_ref().unwrap().clone()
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
        let plan = &scene.nodes["top"].analytic_region.as_ref().unwrap().backdrop;
        let wire = serde_json::to_value(plan).unwrap();
        assert_eq!(wire["axes"].as_array().unwrap().len(), 6);
    }

    #[test]
    fn normalized_box_preserves_the_uniform_premultiplied_source() {
        let radii = effects::gaussian_box_radii(512.).unwrap();
        for original in [0., 1., 0.105882355_f32, 0.92156863, 0.9607843] {
            let mut value=original;
            for radius in radii {
                let filter=crate::rational_filter::RationalKernel::uniform_box(radius).unwrap();
                for _ in 0..2 { value=filter.convolve(&vec![value;radius as usize*2+1]).unwrap(); }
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
        assert!(blur.effects[1].filter.axes.iter().all(|pass| bounded(pass.output)));
        assert!(blur.effects[1].filter.axes.iter().any(|pass| pass.radius > 512));
        assert!(frost.backdrop.is_some());
        assert_eq!(scene.output, Some(Rect::new(256, 300, 514, 514)));
    }
}
