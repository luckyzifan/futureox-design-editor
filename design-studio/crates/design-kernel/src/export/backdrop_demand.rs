use super::{ExportPadding, backdrop_padding, checked_backdrop_padding, visit_backdrops};
use crate::{
    Engine, RenderOptions,
    fidelity::RasterProfile,
    geometry_snapshot::{Prepared, prepare_node_geometry},
    math::{Rect, Transform},
    scene::{Document, Effect, Node},
};
use std::collections::HashMap;

/// Lives for one immutable, resolved export. The normal padding rule keeps
/// its previous result wherever it fits. Overcounted tiles instead prove a
/// smaller extent from their actual painter dependencies, including glass.
pub(super) struct BackdropDemand {
    camera: Transform,
    density: i32,
    compatible: bool,
    analytic_backdrops: Option<Vec<(Rect, f64)>>,
    prepared: Option<HashMap<String, Prepared>>,
}

impl BackdropDemand {
    pub(super) fn new(engine: &Engine, options: &RenderOptions) -> Result<Option<Self>, String> {
        let Some(doc) = &engine.doc else {
            return Ok(None);
        };
        if options.animation.is_some()
            || doc.color_management.is_some()
            || doc
                .nodes
                .values()
                .any(|n| n.visible && n.effects.iter().any(|e| e.visible && e.kind == "zoom-blur"))
        {
            return Ok(None);
        }
        let density = if options.raster_profile.is_export() {
            2
        } else {
            1
        };
        let compatible = options.raster_profile != RasterProfile::Analytic;
        let page = doc
            .pages
            .iter()
            .find(|p| p.id == options.page_id)
            .ok_or("Page not found")?;
        // Changing the region origin can change byte sampling along a shadow.
        // Only a visible glass reader on the exported page can justify the
        // new regional path. Inspect the actual tree, not every document page.
        let mut stack: Vec<_> = page.children.iter().collect();
        let mut glass = false;
        while let Some(id) = stack.pop() {
            let node = &doc.nodes[id];
            if !node.visible || node.opacity <= 0. {
                continue;
            }
            if node
                .effects
                .iter()
                .any(|fx| fx.visible && matches!(fx.kind.as_str(), "shadow" | "inner-shadow"))
            {
                glass = false;
                break;
            }
            glass |= node.backdrop_effect().is_some_and(|fx| fx.kind == "glass");
            stack.extend(node.render_children());
        }
        if !glass && compatible {
            return Ok(None);
        }
        let view = options.view;
        let scale = view.zoom * f64::from(density);
        let camera = Transform([
            scale,
            0.,
            0.,
            scale,
            view.x * f64::from(density),
            view.y * f64::from(density),
        ]);
        // Retain the original analytic multi-backdrop rule for ordinary
        // pages. Only retry the tighter dependency proof on a budget miss.
        let analytic_backdrops = if glass {
            None
        } else {
            let mut entries = Vec::new();
            visit_backdrops(doc, &page.children, camera, true, |rect, support| {
                entries.push((rect, support))
            })?;
            if entries.len() < 2 {
                return Ok(None);
            }
            Some(entries)
        };
        Ok(Some(Self {
            analytic_backdrops,
            camera,
            density,
            compatible,
            prepared: None,
        }))
    }

    pub(super) fn padding(
        &mut self,
        engine: &mut Engine,
        options: &RenderOptions,
        tile: Rect,
    ) -> Result<ExportPadding, String> {
        if let Some(entries) = &self.analytic_backdrops {
            let search = tile.expand(2048);
            let total = entries
                .iter()
                .filter(|(bounds, _)| !bounds.intersect(search).empty())
                .map(|(_, support)| support)
                .sum();
            if let Ok(padding) = checked_backdrop_padding(total, 1.) {
                return Ok(ExportPadding::Extra(padding));
            }
        }
        let doc = engine
            .doc
            .as_ref()
            .ok_or("Load a document before exporting")?;
        let page = doc
            .pages
            .iter()
            .find(|p| p.id == options.page_id)
            .ok_or("Page not found")?;
        if self.prepared.is_none() {
            // Only dependencies inside this existing limit can be admitted.
            // The full export guard includes them with the same path flattening,
            // stroke and clip bounds the actual CPU painter already uses.
            let density = self.density as u32;
            let guard =
                Rect::new(0, 0, options.width * density, options.height * density).expand(2048);
            let mut prepared = HashMap::new();
            let mut segments = 0;
            for root in &page.children {
                prepare_node_geometry(
                    root,
                    self.camera,
                    (doc, &engine.fonts, guard, self.compatible),
                    &mut engine.paths,
                    &mut engine.local_strokes,
                    &mut prepared,
                    &mut segments,
                )?;
            }
            self.prepared = Some(prepared);
        }
        let prepared = self.prepared.as_ref().unwrap();
        let density = self.density;
        let device_tile = if density == 1 {
            tile
        } else {
            Rect::new(
                tile.x * density,
                tile.y * density,
                tile.w * density as u32,
                tile.h * density as u32,
            )
        };
        let search = device_tile.expand(2048);
        let mut input = device_tile;
        if demand(
            doc,
            prepared,
            &page.children,
            device_tile,
            search,
            &mut input,
            self.compatible,
        )?
        .is_none()
        {
            return backdrop_padding(engine, options, tile).map(ExportPadding::Extra);
        }
        let margin = [
            device_tile.x - input.x,
            device_tile.y - input.y,
            input.right() - device_tile.right(),
            input.bottom() - device_tile.bottom(),
        ]
        .into_iter()
        .max()
        .unwrap();
        checked_backdrop_padding(f64::from(margin), 1.)?;
        // This rectangle already includes both the foreground and backdrop
        // reads. Keep its actual four edges instead of expanding it again.
        Ok(ExportPadding::Required(input))
    }
}

fn valid_backdrop(fx: &Effect, n: &Node) -> bool {
    if fx.sketch_backdrop
        || fx.is_sketch_glass()
        || fx.gradient_blur.is_some()
        || fx.color_controls.is_some()
    {
        return false;
    }
    if fx.kind == "background-blur" {
        return true;
    }
    fx.kind == "glass" && fx.glass.is_some() && crate::optics::GlassShape::from_node(n).is_some()
}

fn backdrop_reads(fx: &Effect, n: &Node, p: &Prepared, covered: Rect) -> Result<Rect, String> {
    let samples = if fx.kind == "glass" {
        let shape = crate::optics::GlassShape::from_node(n).ok_or("Missing glass shape")?;
        let glass = fx.evaluated_glass().ok_or("Missing glass parameters")?;
        crate::optics::input_region(p.bounds, covered, shape, p.matrix, &glass, None)?
    } else {
        covered
    };
    let scale = p.matrix.max_scale();
    let sigma = if fx.is_sketch_glass() {
        fx.sketch_backdrop_sigma(scale)
    } else {
        fx.backdrop_radius() * scale / 2.
    };
    let reach = crate::effects::gaussian_box_radii(sigma)?
        .into_iter()
        .sum::<u32>() as i32;
    Ok(samples.expand(reach + 2).intersect(p.bounds))
}

fn blur_reach(fx: &Effect, scale: f64, compatible: bool) -> Result<i32, String> {
    let radius = fx.blur_radius() * scale;
    if compatible {
        return Ok(radius.ceil() as i32);
    }
    let sigma = radius / 2.;
    Ok(crate::effects::gaussian_box_radii(sigma)?
        .into_iter()
        .sum::<u32>() as i32)
}

/// Walk each isolated group in reverse paint order. A backdrop grows the
/// demand on its earlier siblings only within the same target. A foreground
/// filter grows its own source extent. It cannot make unrelated backdrops
/// cumulative. The caller still renders the original scene and effects.
fn demand(
    doc: &Document,
    prepared: &HashMap<String, Prepared>,
    children: &[String],
    mut needed: Rect,
    domain: Rect,
    input: &mut Rect,
    compatible: bool,
) -> Result<Option<Rect>, String> {
    for (i, id) in children.iter().rev().enumerate() {
        if i % 64 == 0 {
            crate::render_cancellation::checkpoint()?;
        }
        let n = &doc.nodes[id];
        let Some(p) = prepared.get(id) else { continue };
        if !n.visible || n.opacity <= 0. {
            continue;
        }
        let output = needed.intersect(p.bounds);
        if output.empty() {
            continue;
        }
        if n.mask
            || n.boolean_operation.is_some()
            || doc.mask_child(n).is_some()
            || p.matrix.inverse().is_err()
        {
            return Ok(None);
        }
        let mut visible = n.effects.iter().filter(|e| e.visible);
        if !n.render_children().is_empty() {
            let backdrop = n.backdrop_effect();
            if !visible.all(|other| {
                backdrop.is_some_and(|fx| std::ptr::eq(fx, other) && valid_backdrop(fx, n))
            }) {
                return Ok(None);
            }
            let Some(child_needed) = demand(
                doc,
                prepared,
                n.render_children(),
                output,
                p.bounds,
                input,
                compatible,
            )?
            else {
                return Ok(None);
            };
            if n.passes_backdrop() {
                needed = needed.union(child_needed);
            }
            if let Some(fx) = backdrop {
                let covered = child_needed.intersect(p.fill_program_bounds);
                if covered.empty() {
                    continue;
                }
                let reads = backdrop_reads(fx, n, p, covered)?;
                *input = input.union(reads);
                needed = needed.union(reads.intersect(domain));
            }
        } else if let Some(fx) = n.backdrop_effect() {
            if !valid_backdrop(fx, n) || visible.any(|other| !std::ptr::eq(fx, other)) {
                return Ok(None);
            }
            let covered = output.intersect(p.fill_program_bounds);
            if covered.empty() {
                continue;
            }
            let reads = backdrop_reads(fx, n, p, covered)?;
            *input = input.union(reads);
            needed = needed.union(reads.intersect(domain));
        } else {
            if visible.any(|effect| {
                effect.gradient_blur.is_some()
                    || !matches!(
                        effect.kind.as_str(),
                        "blur" | "gaussian-blur" | "shadow" | "inner-shadow"
                    )
            }) {
                return Ok(None);
            }
            let mut blur_only = true;
            let mut blur_halo = 0i32;
            for effect in n.effects.iter().filter(|e| e.visible) {
                if effect.kind == "blur" {
                    blur_halo = blur_halo.saturating_add(blur_reach(
                        effect,
                        p.matrix.max_scale(),
                        compatible,
                    )?);
                } else {
                    blur_only = false;
                    break;
                }
            }
            let halo = if blur_only { blur_halo } else { p.halo };
            if halo > 0 {
                *input = input.union(output.expand(halo + 2));
            }
        }
    }
    Ok(Some(needed))
}
