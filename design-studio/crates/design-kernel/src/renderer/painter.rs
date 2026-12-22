//! The per-frame painter. `Engine` owns documents, caches and residency; the
//! `Painter` it spawns for one frame shades prepared geometry into surfaces.
use super::*;

#[derive(Clone, Copy)]
pub(super) struct BackdropCapture {
    pub(super) input: Rect,
    pub(super) samples: Rect,
}

// A backdrop dependency region and a pointwise storage band have different
// sampling contracts. A band never changes the enclosing paint domain.
#[derive(Clone, Copy)]
pub(super) enum NodeWindow {
    Full,
    Regional(Rect),
    // The sole glass reader owns the complete filter input and knows the
    // area its rays read. Later roots need only the viewport destination.
    OwnedBackdrop { viewport: Rect, samples: Rect },
    Band(Rect),
}

impl NodeWindow {
    // Count a logical layer once, when its first row is visited. The surface
    // ledger still accounts for the actual allocations of every band.
    fn first_visit(self, bounds: Rect) -> bool {
        !matches!(self, Self::Band(part) if part.y > bounds.y)
    }
}

pub(super) struct Painter<'a> {
    pub(super) concealed_glass: &'a HashSet<String>,
    pub(super) parents: Option<&'a crate::render_index::Parents>,
    pub(super) doc: &'a Document,
    pub(super) prepared: &'a HashMap<String, Prepared>,
    pub(super) images: &'a mut Images,
    pub(super) image_planes: &'a mut crate::image_plane::ImagePlaneCache,
    pub(super) stats: &'a mut Stats,
    pub(super) budget: Budget,
    pub(super) extent: Rect,
    pub(super) viewport: Rect,
    pub(super) compatible: bool,
    pub(super) coverage_compatible: bool,
    pub(super) profile: crate::fidelity::RasterProfile,
    pub(super) interactive_effects: bool,
    pub(super) display_degrade: bool,
    pub(super) sketch_reduced_group: Option<&'a Node>,
    pub(super) clipped_export_target: bool,
    pub(super) png_region: bool,
    pub(super) png_frame: Option<Rect>,
    pub(super) flush_backdrop_frame: Option<&'a Node>,
    pub(super) compact_export_groups: bool,
    pub(super) sample: Option<usize>,
    /// Group opacity applied after the measured gradient's RGBA8 stage.
    /// Paint opacity stays inside the gradient sample when this is absent.
    pub(super) post_byte_opacity: Option<f32>,
    pub(super) raster_workspace: RasterWorkspace,
    pub(super) pose_prefix: Option<&'a mut PosePrefix>,
    pub(super) settled_cuts: Arc<Mutex<SettledCuts>>,
    pub(super) prefix_view: PrefixView,
    pub(super) prefix_allocations: Vec<Allocation>,
    pub(super) false_half_fixes: Vec<crate::fidelity::FalseHalfFix>,
    /// Tints inherited from Sketch groups/instances. They paint on each child's
    /// own material before that child's shadows, so a tinted group does not
    /// recolour descendant shadows.
    pub(super) inherited_tints: Vec<(Pixel, String)>,
    /// Per-frame regional dependency proofs keyed by immutable node address.
    /// The document cannot change while a Painter is alive.
    pub(super) regional_classes: std::cell::RefCell<HashMap<usize, RegionalClass>>,
}

#[derive(Clone, Copy)]
pub(super) struct RegionalClass {
    /// Same predicate as the previous recursive `bounded_node` walk.
    bounded: bool,
    /// A regional read for this subtree never expands past its requested
    /// output rectangle (no backdrop capture or unbounded reader below it).
    within: bool,
}

enum TextureBundle {
    Unhandled,
    Captured,
    Passthrough,
}

mod glass_optics;
mod texture_clip_rectangle;
use texture_clip_rectangle::texture_clip_rectangle;

impl Drop for Painter<'_> {
    fn drop(&mut self) {
        let usage = self.budget.usage();
        self.stats.allocated_layer_pixels += usage.allocated_surface_pixels;
        self.stats.peak_layer_pixels = self.stats.peak_layer_pixels.max(usage.peak_surface_pixels);
        self.stats.peak_compositing_bytes = self.stats.peak_compositing_bytes.max(usage.peak_bytes);
    }
}
struct SharedShade {
    blend_mode: crate::blend::BlendMode,
    software: bool,
    compatible: bool,
    sample: Option<usize>,
    direct_constant: Option<Pixel>,
    quantized_solid: Option<Pixel>,
    solid: Option<Pixel>,
}

mod solid;
use solid::{fill_opaque_row, shade_normal_row};

fn shade_shared_row(
    mask: &(impl Coverage + Sync),
    shared: &crate::paint::SharedPaint<'_>,
    flags: &SharedShade,
    y: i32,
    origin_x: i32,
    row: &mut [Pixel],
) -> usize {
    if !flags.compatible
        && flags.blend_mode == crate::blend::BlendMode::Normal
        && let Some(color) = flags.solid
    {
        return shade_normal_row(mask, y, origin_x, row, color);
    }
    let mut shaded = 0usize;
    for (local, pixel) in row.iter_mut().enumerate() {
        let x = origin_x + local as i32;
        let alpha = mask.at(x, y);
        if alpha <= 0. {
            continue;
        }
        if (0. ..=1.).contains(&alpha)
            && let Some(source) = flags.direct_constant
        {
            let source = source.opacity(alpha);
            if flags.software {
                *pixel = Pixel(crate::software_raster::over(pixel.0, source.0));
            } else {
                let factor = 1. - source.0[3];
                *pixel = Pixel(std::array::from_fn(|c| {
                    let value = pixel.0[c].mul_add(factor, source.0[c]);
                    f32::from(crate::figma_sampling::encode_unorm8(value.clamp(0., 1.))) / 255.
                }));
            }
            shaded += 1;
            continue;
        }
        let painted = if let Some(painted) = flags.quantized_solid.filter(|_| alpha == 1.) {
            painted
        } else {
            let (sx, sy) = flags
                .sample
                .map_or((0.5, 0.5), |i| crate::fidelity::SAMPLE_OFFSETS[i]);
            let mut painted = if let Some(solid) = flags.solid {
                solid
            } else {
                let point = Point::new(x as f64 + sx, y as f64 + sy);
                if flags.compatible && flags.sample.is_some() && alpha == 1. {
                    shared.at_rgba8(point)
                } else {
                    shared.at(point)
                }
            }
            .opacity(alpha);
            if flags.compatible && flags.sample.is_some() {
                painted = painted.rgba8_quantized();
            }
            painted
        };
        *pixel = crate::blend::over_mode(*pixel, painted, flags.blend_mode);
        if flags.compatible {
            *pixel = pixel.rgba8_quantized();
        }
        shaded += 1;
    }
    shaded
}

impl Painter<'_> {
    fn clipped_backdrop_base(&self, node: &Node) -> Option<Pixel> {
        let parent = self.parents?.ancestors(&node.id).next()?;
        crate::sketch_progressive_blur::clipped_backdrop_base(
            self.doc,
            self.doc.nodes.get(parent)?,
            node,
        )
    }

    fn clamp_sketch_backdrop_controls(&self, surface: &mut Surface) {
        if self.doc.color_management.is_some() {
            return;
        }
        for pixel in &mut surface.pixels {
            let alpha = pixel.0[3].clamp(0., 1.);
            pixel.0 = [
                pixel.0[0].clamp(0., alpha),
                pixel.0[1].clamp(0., alpha),
                pixel.0[2].clamp(0., alpha),
                alpha,
            ];
        }
    }

    fn texture_bundle(
        &mut self,
        node: &Node,
        matrix: Transform,
        targets: &mut [Surface; 4],
        clip: Option<&AccountedSamples>,
    ) -> Result<TextureBundle, String> {
        if !self.compatible || !self.profile.is_export() {
            return Ok(TextureBundle::Unhandled);
        }
        let Some(effect) = node
            .effects
            .iter()
            .find(|e| e.visible && e.kind == "texture")
        else {
            return Ok(TextureBundle::Unhandled);
        };
        let Some(replay) = crate::texture_replay::recipe(self.doc, node, matrix, effect)? else {
            return Ok(TextureBundle::Unhandled);
        };
        let clip = clip.ok_or("Texture replay is missing its rectangular parent clip")?;
        let viewport = self.viewport.intersect(targets[0].rect);
        let tiles = replay.tiles(viewport)?;
        let region = tiles
            .iter()
            .map(|(_, r)| *r)
            .reduce(Rect::union)
            .unwrap_or(Rect::new(viewport.x, viewport.y, 0, 0));
        let mut sample_viewports = [Rect::default(); 4];
        for sample in 0..4 {
            if targets[sample].rect != targets[0].rect {
                return Err("Texture replay sample targets disagree".into());
            }
            sample_viewports[sample] = texture_clip_rectangle(&clip.plane(sample), region)?;
        }

        // Classify every tile/pass before painting. The low-radius contract is
        // ordinary paint with TEXTURE omitted; it must never re-enter the old
        // noise path or paint the entire node once for each empty tile.
        let mut capture = false;
        let mut passthrough = false;
        let mut unsupported = false;
        for (origin, _) in &tiles {
            for (sample, viewport) in sample_viewports.iter().enumerate() {
                match replay.tile(*origin, sample, *viewport)? {
                    crate::texture_replay::TileOutcome::Empty => (),
                    crate::texture_replay::TileOutcome::Passthrough => passthrough = true,
                    crate::texture_replay::TileOutcome::Capture(_) => capture = true,
                    crate::texture_replay::TileOutcome::Unsupported => unsupported = true,
                }
            }
        }
        // A legal, uncalibrated empty source falls back for the whole node.
        // Complete preflight first so an unrelated invalid-input error is not
        // hidden, and never return to ordinary paint after a partial capture.
        if unsupported {
            return Ok(TextureBundle::Unhandled);
        }
        if capture && passthrough {
            return Err("Texture replay mixes capture and passthrough tiles".into());
        }
        if passthrough {
            return Ok(TextureBundle::Passthrough);
        }
        for (origin, _) in tiles {
            for (sample, viewport) in sample_viewports.iter().enumerate() {
                match replay.tile(origin, sample, *viewport)? {
                    crate::texture_replay::TileOutcome::Empty => (),
                    crate::texture_replay::TileOutcome::Passthrough
                    | crate::texture_replay::TileOutcome::Unsupported => {
                        return Err("Texture replay changed its activation during rendering".into());
                    }
                    crate::texture_replay::TileOutcome::Capture(tile) => {
                        tile.render_into(&mut targets[sample])?;
                        let r = tile.capture.effect_rect;
                        let side = tile.capture.capture_pixels as i32;
                        let width = ((r[0] + r[2]).min(side) - r[0].max(0)).max(0) as usize;
                        let height = ((r[1] + r[3]).min(side) - r[1].max(0)).max(0) as usize;
                        self.stats.shaded_pixels += tile.expanded.coverage.pixels()
                            + tile.original.as_ref().map_or(0, |p| p.coverage.pixels())
                            + width * height
                            + tile.copyback_region.pixels();
                    }
                }
            }
        }
        if capture {
            self.stats.effect_layers += 1;
        }
        // The eligible leaf is the root frame's last child and has no later
        // readers. Only the requested viewport needs a parent writeback.
        Ok(TextureBundle::Captured)
    }

    fn allocate_bundle(&mut self, r: Rect) -> Result<[Surface; 4], String> {
        let mut out = Vec::with_capacity(4);
        for _ in 0..4 {
            out.push(self.allocate(r)?);
        }
        out.try_into().map_err(|_| "Invalid sample bundle".into())
    }

    fn paint_solid_progressive_blur(
        &mut self,
        node: &Node,
        prepared: &Prepared,
        targets: &mut [Surface; 4],
        clip: Option<&AccountedSamples>,
    ) -> Result<bool, String> {
        let ([paint], [effect]) = (node.fills.as_slice(), node.effects.as_slice()) else {
            return Ok(false);
        };
        let Some(gradient) = &effect.gradient_blur else {
            return Ok(false);
        };
        if node.kind != "rectangle"
            || node.opacity != 1.
            || node.blend != "normal"
            || node.mask
            || node.clip
            || !node.children.is_empty()
            || !node.strokes.is_empty()
            || !paint.visible
            || paint.kind != "solid"
            || paint.blend != "normal"
            || !effect.visible
            || effect.kind != "blur"
        {
            return Ok(false);
        }
        let radius = f64::from((effect.blur_radius() * prepared.matrix.max_scale()) as f32);
        if !(1. ..=512.).contains(&radius) || radius.fract() != 0. {
            return Ok(false);
        }
        // A solid over a clear layer has one byte color per covered sample.
        // Resolve the original four coverage bits directly. The tent's
        // integer support bounds all nonzero pixels of this isolated layer.
        let rgba = crate::color::pixel(
            self.doc.color_management,
            &paint.color,
            paint.opacity as f32,
        )?
        .0
        .map(|value| u32::from(crate::figma_sampling::encode_unorm8(value)));
        let rect = prepared
            .fill_program_bounds
            .expand(radius as i32)
            .intersect(prepared.bounds)
            .intersect(self.extent);
        let fill = self.rasterize_bundle(&prepared.fill, rect, node.fill_even_odd())?;
        let mut sharp = self.allocate(rect)?;
        for y in rect.y..rect.bottom() {
            for x in rect.x..rect.right() {
                let covered = (0..4)
                    .map(|sample| fill.at(sample, x, y) as u32)
                    .sum::<u32>();
                sharp.pixels[rect.index(x, y).expect("solid blur source")] =
                    Pixel(rgba.map(|byte| ((byte * covered + 2) / 4) as f32 / 255.));
                self.stats.shaded_pixels += covered as usize;
            }
        }
        drop(fill);
        let inverse = prepared.matrix.inverse_composed(rect)?;
        let mut sharp = self.mix_background_endpoints(
            &sharp,
            effect.radius,
            gradient,
            prepared.matrix.max_scale(),
            inverse,
            Point::default(),
            false,
        )?;
        if self.compatible {
            sharp.quantize_rgba8();
        }
        for (sample, target) in targets.iter_mut().enumerate() {
            let region = rect.intersect(target.rect);
            for y in region.y..region.bottom() {
                for x in region.x..region.right() {
                    let opacity = clip.map_or(1., |mask| mask.at(sample, x, y));
                    let index = target.rect.index(x, y).expect("solid blur destination");
                    target.pixels[index] = crate::blend::over_mode(
                        target.pixels[index],
                        sharp.at(x, y).opacity(opacity),
                        crate::blend::BlendMode::Normal,
                    )
                    .rgba8_quantized();
                }
            }
        }
        self.sample = None;
        self.stats.effect_layers += 1;
        Ok(true)
    }
    fn resolve_backdrop(
        &mut self,
        r: Rect,
        origin: Point,
        targets: &[Surface; 4],
        rotated: Option<crate::sketch_progressive_blur::RotatedBackdrop>,
    ) -> Result<Surface, String> {
        let mut out = self.allocate(r)?;
        let location = |x: i32, y: i32| {
            let p = Point::new(
                origin.x + f64::from(x - r.x) + 0.5,
                origin.y + f64::from(y - r.y) + 0.5,
            );
            rotated.map_or(p, |capture| capture.sample(p))
        };
        if !self.compatible {
            for y in r.y..r.bottom() {
                for x in r.x..r.right() {
                    let mut sum = [0.; 4];
                    let at = location(x, y);
                    for t in targets {
                        let p = t.sample_linear(at.x, at.y);
                        for (c, value) in sum.iter_mut().enumerate() {
                            *value += p.0[c] * 0.25;
                        }
                    }
                    out.pixels[r.index(x, y).expect("backdrop")] = Pixel(sum);
                }
            }
            self.stats.backdrop_reads += 1;
            return Ok(out);
        }
        let rounded_origin = Point::new(origin.x.round(), origin.y.round());
        // For byte surfaces, the total off-center tap mass bounds the
        // pre-rounding change by 255 * (|dx| + |dy|) codes. This threshold
        // keeps that change below half a code even across a transparent edge.
        let centered = rotated.is_none()
            && (origin.x - rounded_origin.x).abs() + (origin.y - rounded_origin.y).abs()
                <= 1. / 1024.;
        for y in r.y..r.bottom() {
            for x in r.x..r.right() {
                let mut sum = [0_u32; 4];
                let at = if centered {
                    Point::new(
                        rounded_origin.x + f64::from(x - r.x),
                        rounded_origin.y + f64::from(y - r.y),
                    )
                } else {
                    location(x, y)
                };
                for t in targets {
                    let p = if centered {
                        t.at(at.x as i32, at.y as i32)
                    } else {
                        t.sample_rgba8(at.x, at.y)
                    };
                    for (c, value) in sum.iter_mut().enumerate() {
                        *value += (p.0[c].clamp(0., 1.) * 255.).round_ties_even() as u32;
                    }
                }
                out.pixels[r.index(x, y).expect("backdrop")] =
                    Pixel(sum.map(|v| ((v + 2) / 4) as f32 / 255.));
            }
        }
        self.stats.backdrop_reads += 1;
        Ok(out)
    }
    pub(super) fn paint_siblings(
        &mut self,
        ids: &[String],
        targets: &mut [Surface; 4],
        clip: Option<&AccountedSamples>,
        outline: bool,
        skip: Option<&str>,
    ) -> Result<(), String> {
        let mut clean: Option<[Surface; 4]> = None;
        for (i, id) in ids.iter().enumerate() {
            if skip == Some(id) {
                clean = None;
                continue;
            }
            let n = &self.doc.nodes[id];
            let continues = !outline
                && !n.effects.is_empty()
                && crate::optics::next_glass_consumer(self.doc, n, ids.get(i + 1)).is_some_and(
                    |upper| {
                        self.prepared
                            .get(id)
                            .zip(self.prepared.get(&upper.id))
                            .is_some_and(|(a, b)| !a.bounds.intersect(b.bounds).empty())
                    },
                );
            let reads_prior = clean.is_some();
            if continues && clean.is_none() && !self.concealed_glass.contains(id) {
                let mut reads = Rect::default();
                for pair in ids[i..].windows(2) {
                    let Some(front) = crate::optics::next_glass_consumer(
                        self.doc,
                        &self.doc.nodes[&pair[0]],
                        Some(&pair[1]),
                    ) else {
                        break;
                    };
                    let Some(prepared) = self.prepared.get(&front.id) else {
                        break;
                    };
                    let capture = if front
                        .backdrop_effect()
                        .is_some_and(|e| e.kind == "background-blur")
                    {
                        let [x, y, w, h] =
                            crate::coverage::backdrop_box(prepared.fill_bounds, self.extent);
                        Rect::from_points([Point::new(x, y), Point::new(x + w, y + h)].into_iter())
                    } else {
                        prepared.bounds.intersect(self.extent)
                    };
                    reads = reads.union(capture.expand(2).intersect(targets[0].rect));
                }
                if !reads.empty() {
                    let mut original = self.allocate_bundle(reads)?;
                    for (dst, src) in original.iter_mut().zip(&*targets) {
                        for (row, y) in dst
                            .pixels
                            .chunks_exact_mut(reads.w as usize)
                            .zip(reads.y..reads.bottom())
                        {
                            let start = src
                                .rect
                                .index(reads.x, y)
                                .expect("optical prefix in target");
                            row.copy_from_slice(&src.pixels[start..start + reads.w as usize]);
                        }
                    }
                    clean = Some(original);
                }
            }
            self.node_bundle_with_outline(
                id,
                targets,
                clip,
                outline,
                if reads_prior { clean.as_ref() } else { None },
                false,
            )?;
            if !continues {
                clean = None;
            } else if let Some(base) = &mut clean
                && !crate::optics::unpainted_lens(n)
            {
                self.node_bundle_with_outline(id, base, clip, outline, None, true)?;
            }
        }
        Ok(())
    }
    fn node_bundle_with_outline(
        &mut self,
        id: &str,
        targets: &mut [Surface; 4],
        clip: Option<&AccountedSamples>,
        inherited_outline: bool,
        clean_backdrop: Option<&[Surface; 4]>,
        omit_optics: bool,
    ) -> Result<(), String> {
        let original = &self.doc.nodes[id];
        let geometric =
            inherited_outline || original.mask && original.mask_type.as_deref() == Some("outline");
        let outline = original.outline_mask_node(inherited_outline);
        let n = outline.as_ref().unwrap_or(original);
        if !n.visible || n.opacity <= 0. {
            return Ok(());
        }
        let Some(prepared) = self.prepared.get(id) else {
            return Ok(());
        };
        if prepared.bounds.intersect(targets[0].rect).empty()
            && prepared.bounds.intersect(self.viewport).empty()
        {
            self.stats.culled += 1;
            return Ok(());
        }
        let m = prepared.matrix;
        let scale = m.max_scale();
        let full = prepared.bounds.intersect(self.extent);
        let r = if outline.is_none() {
            self.shadow_composite_rect(original, prepared, scale)
                .unwrap_or(full)
        } else {
            full
        };
        self.stats.nodes += 1;
        let texture_passthrough = match self.texture_bundle(n, m, targets, clip)? {
            TextureBundle::Captured => return Ok(()),
            TextureBundle::Passthrough => true,
            TextureBundle::Unhandled => false,
        };
        if self.clipped_export_target
            && self.paint_solid_progressive_blur(n, prepared, targets, clip)?
        {
            return Ok(());
        }
        let fill =
            self.rasterize_bundle(&prepared.fill, r, n.fill_even_odd() && n.kind != "text")?;
        let mask_id = self.doc.mask_child(n).map(|m| &m.id);
        let tint_depth = self.inherited_tints.len();
        let inherited_tints = self.inherited_tints.clone();
        let has_children = !n.render_children().is_empty();
        let children = n.render_children();
        let mask_index = mask_id.and_then(|id| children.iter().position(|child| child == id));
        // Figma/Sketch masks own the siblings above them only; `Ignore
        // Underlying Mask` ends the run. Lower siblings and the tail after the
        // break paint normally instead of being clipped by the mask.
        let break_index = mask_index.map_or(0, |at| {
            children
                .iter()
                .enumerate()
                .skip(at + 1)
                .find(|(_, child)| {
                    self.doc
                        .nodes
                        .get(*child)
                        .is_some_and(|node| node.mask_chain == Some(crate::scene::MaskChain::Break))
                })
                .map_or(children.len(), |(index, _)| index)
        });
        let own_tints = n
            .tint_paints()
            .map(|paint| {
                crate::color::pixel(
                    self.doc.color_management,
                    &paint.color,
                    paint.opacity as f32,
                )
                .map(|pixel| (pixel, paint.blend.clone()))
            })
            .collect::<Result<Vec<_>, _>>()?;
        // A container's tint belongs to its descendants: applying it to the
        // completed child composite also recoloured child shadows, which
        // Sketch paints from the child's own untinted effect material.
        if has_children {
            for tint in &own_tints {
                self.inherited_tints.push(tint.clone());
            }
        }
        // A clipped, opaque container completely replaces the destination under
        // every covered sample. Painting it in place avoids four viewport copies.
        let in_place = self.inherited_tints.is_empty()
            && clip.is_none()
            && paints_opaque_clip_in_place(self.doc, n);
        if in_place {
            for sample in 0..4 {
                self.sample = Some(sample);
                for paint in n.background_fills() {
                    self.paint(
                        n,
                        paint,
                        m,
                        &fill.plane(sample),
                        &mut targets[sample],
                        true,
                        |_, _| 1.,
                    )?;
                }
            }
            self.paint_siblings(n.render_children(), targets, Some(&fill), geometric, None)?;
            self.sample = None;
            return Ok(());
        }
        if self.doc.node_passes_backdrop(n)
            && n.opacity == 1.
            && mask_id.is_none()
            && n.tint_paint().is_none()
            && n.background_fills().all(|p| !p.visible)
            && !crate::individual_stroke::node_has_visible_stroke(n)
            && n.effects.iter().all(|e| !e.visible)
        {
            let combined = match (n.clip, clip) {
                (true, Some(parent)) => {
                    let masks = fill.intersect(parent);
                    let allocation = self.budget.reserve(masks.rect.pixels(), 1, false)?;
                    Some(AccountedSamples {
                        masks,
                        _allocation: allocation,
                    })
                }
                _ => None,
            };
            let child_clip = combined
                .as_ref()
                .or(if n.clip { Some(&fill) } else { clip });
            self.paint_siblings(n.render_children(), targets, child_clip, geometric, None)?;
            self.sample = None;
            return Ok(());
        }
        // A single normal fill in an otherwise empty leaf is one source-over
        // onto the backdrop, matching WebGPU GpuRenderer's non-isolated leaf
        // fast path. Isolating the leaf quantizes the premultiplied fill onto
        // transparent RGBA8 and quantizes the composite a second time, moving
        // partial-opacity solid and measured-gradient exports by one code.
        let direct_leaf_fill = if mask_id.is_none()
            && self.compatible
            && !self.profile.is_software()
            && !texture_passthrough
            && !n.mask
            && n.projected_inset_stroke.is_none()
            && n.opacity == 1.
            && n.blend == "normal"
            && !n.passes_backdrop()
            && n.boolean_operation.is_none()
            && n.tint_paint().is_none()
            && self.inherited_tints.is_empty()
            && n.render_children().is_empty()
            && n.effects.iter().all(|e| !e.visible)
            && !crate::individual_stroke::node_has_visible_stroke(n)
        {
            let mut visible = n.fills.iter().filter(|paint| paint.visible);
            visible.next().filter(|paint| {
                visible.next().is_none()
                    && paint.blend == "normal"
                    && (!crate::figma_gradient::supported(paint, m)
                        || crate::figma_gradient::direct_partial_leaf(n, m, self.profile))
            })
        } else {
            None
        };
        if let Some(paint) = direct_leaf_fill {
            for sample in 0..4 {
                self.sample = Some(sample);
                self.paint(
                    n,
                    paint,
                    m,
                    &fill.plane(sample),
                    &mut targets[sample],
                    false,
                    |x, y| clip.map_or(1., |mask| mask.at(sample, x, y)),
                )?;
            }
            self.sample = None;
            return Ok(());
        }
        // An isolating frame around an opaque measured gradient has its own
        // RGBA8 stage before opacity. Scaling the quantized sample, then
        // source-over, is the Chrome export. Isolating the leaf and blending
        // with the rational byte weight moves that export by one code.
        if mask_id.is_none() && self.direct_isolated_gradient_opacity(n) {
            let child_id = n.render_children()[0].clone();
            let child_prepared = &self.prepared[&child_id];
            let child_fill_path = Arc::clone(&child_prepared.fill);
            let child_matrix = child_prepared.matrix;
            let child_bounds = child_prepared.bounds.intersect(self.extent);
            let group_fill_path = n.clip.then(|| Arc::clone(&self.prepared[id].fill));
            let opacity = n.opacity as f32;
            let doc = self.doc;
            let child = &doc.nodes[&child_id];
            let paint = child
                .fills
                .iter()
                .find(|paint| paint.visible && paint.opacity > 0.)
                .expect("opaque measured gradient");
            let child_fill = self.rasterize_bundle(&child_fill_path, child_bounds, false)?;
            let group_fill = group_fill_path
                .as_ref()
                .map(|path| self.rasterize_bundle(path, r, false))
                .transpose()?;
            for sample in 0..4 {
                self.sample = Some(sample);
                self.post_byte_opacity = Some(opacity);
                let painted = self.paint(
                    child,
                    paint,
                    child_matrix,
                    &child_fill.plane(sample),
                    &mut targets[sample],
                    false,
                    |x, y| {
                        let parent = clip.map_or(1., |mask| mask.at(sample, x, y));
                        let group = group_fill.as_ref().map_or(1., |mask| mask.at(sample, x, y));
                        parent * group
                    },
                );
                self.post_byte_opacity = None;
                painted?;
            }
            self.sample = None;
            return Ok(());
        }
        if self.paint_group_directly(n, full) {
            for sample in 0..4 {
                self.sample = Some(sample);
                for paint in n.background_fills() {
                    self.paint(
                        n,
                        paint,
                        m,
                        &fill.plane(sample),
                        &mut targets[sample],
                        true,
                        |_, _| 1.,
                    )?;
                }
            }
            self.sample = None;
            self.paint_siblings(n.render_children(), targets, None, geometric, None)?;
            for (i, stroke) in n
                .strokes
                .iter()
                .enumerate()
                .filter(|(_, s)| crate::individual_stroke::stroke_has_ink(n, s))
            {
                let pre_aligned = crate::individual_stroke::weights_for(n, stroke).is_some()
                    || prepared.fill.is_empty();
                if !prepared.strokes[i].is_empty() {
                    let masks = self.rasterize_bundle(&prepared.strokes[i], r, false)?;
                    for sample in 0..4 {
                        self.sample = Some(sample);
                        self.paint(
                            n,
                            &stroke.paint,
                            m,
                            &masks.plane(sample),
                            &mut targets[sample],
                            pre_aligned || !matches!(stroke.align.as_str(), "inside" | "outside"),
                            |x, y| {
                                if pre_aligned {
                                    1.
                                } else {
                                    match stroke.align.as_str() {
                                        "inside" => fill.at(sample, x, y),
                                        "outside" => 1. - fill.at(sample, x, y),
                                        _ => 1.,
                                    }
                                }
                            },
                        )?;
                    }
                }
                if let Some(open) = prepared.open_strokes.get(i).filter(|o| !o.is_empty()) {
                    let masks = self.rasterize_bundle(open, r, false)?;
                    for sample in 0..4 {
                        self.sample = Some(sample);
                        self.paint(
                            n,
                            &stroke.paint,
                            m,
                            &masks.plane(sample),
                            &mut targets[sample],
                            true,
                            |_, _| 1.,
                        )?;
                    }
                }
            }
            self.sample = None;
            return Ok(());
        }
        let mut layers = self.allocate_bundle(r)?;
        let passthrough = self.doc.node_passes_backdrop(n);
        if passthrough {
            for sample in 0..4 {
                for y in r.y..r.bottom() {
                    for x in r.x..r.right() {
                        layers[sample].pixels[r.index(x, y).expect("backdrop")] =
                            targets[sample].at(x, y);
                    }
                }
            }
        }
        let mut coverage: Option<[Arc<Surface>; 4]> = None;
        let backdrop = n
            .backdrop_effect()
            .filter(|_| !omit_optics && !self.concealed_glass.contains(id));
        if let Some(fx) = backdrop {
            let (resolved_glass, glass_tint) = self.glass_state(fx)?;
            let optical = crate::optics::GlassShape::from_node(n).zip(resolved_glass.as_ref());
            let replay = if clean_backdrop.is_none() && self.compatible && self.profile.is_export()
            {
                crate::glass_capture::recipe(self.doc, n, m, fx)?
            } else {
                None
            };
            let cropped = fx.kind == "background-blur";
            let bounds = crate::coverage::backdrop_box(prepared.fill_bounds, self.extent);
            let rotated_backdrop =
                crate::sketch_progressive_blur::RotatedBackdrop::for_node(self.doc, n, fx, m);
            let covering_frame_pre = self
                .flush_backdrop_frame
                .filter(|frame| {
                    crate::fidelity::full_frame_vector(frame, n)
                        && frame.render_children().iter().any(|child| child == id)
                })
                .and_then(|frame| self.prepared[&frame.id].fill_bounds);
            let dither_frame_pre = covering_frame_pre.filter(|frame| {
                self.profile.is_device_export()
                    && (frame.x - frame.x.round()).abs() <= 1e-8
                    && (frame.y - frame.y.round()).abs() <= 1e-8
                    && prepared.fill_bounds.is_some_and(|b| {
                        (b.x - frame.x).abs() <= 1e-8
                            && (b.y - frame.y).abs() <= 1e-8
                            && (b.width - frame.width).abs() <= 1e-8
                            && (b.height - frame.height).abs() <= 1e-8
                    })
            });
            // Most backdrop layers need coverage only at the final composite.
            // Keep their raster masks instead of making four RGBA copies.
            let filters_coverage = n.effects.iter().any(|e| {
                e.visible
                    && matches!(
                        e.kind.as_str(),
                        "blur" | "gaussian-blur" | "motion-blur" | "zoom-blur"
                    )
            });
            let legacy_glass = fx.kind == "glass" && optical.is_none() && replay.is_none();
            let captured_backdrop_bounds = (cropped
                && replay.is_none()
                && optical.is_none()
                && !filters_coverage
                && !legacy_glass
                && self.compatible
                && self.profile.is_export()
                && rotated_backdrop.is_none()
                && dither_frame_pre.is_none()
                && scale > 0.
                && crate::glass_capture::backdrop_blur_supported(self.doc, n, m, fx))
            .then_some(prepared.fill_bounds)
            .flatten()
            .and_then(|b| {
                let lx0 = f64::from(b.x as f32);
                let ly0 = f64::from(b.y as f32);
                let lx1 = lx0 + b.width;
                let ly1 = ly0 + b.height;
                (lx1 > lx0 && ly1 > ly0 && (lx1 - lx0) <= 512. && (ly1 - ly0) <= 512.)
                    .then_some([lx0, ly0, lx1, ly1])
            });
            let backdrop_inputs = clean_backdrop.unwrap_or(targets);
            if let Some(lens_bounds) = captured_backdrop_bounds {
                let anchor = self.export_backdrop_tile_anchor(id, n, m);
                let reads = crate::glass_capture::render_backdrop_blur_captured_planes(
                    &mut layers,
                    backdrop_inputs,
                    &fill,
                    anchor,
                    lens_bounds,
                    fx.backdrop_radius() as f32,
                    scale as f32,
                    self.viewport,
                    self.profile,
                )?;
                self.stats.backdrop_reads += reads;
            } else {
                let frost = optical.and_then(|_| fx.sketch_frost_aperture(m, bounds));
                let capture = if cropped {
                    Rect::new(0, 0, bounds[2] as u32, bounds[3] as u32)
                } else {
                    frost.unwrap_or(r)
                };
                let origin = if cropped {
                    Point::new(bounds[0], bounds[1])
                } else {
                    Point::new(f64::from(capture.x), f64::from(capture.y))
                };
                let mut background = if replay.is_some() {
                    self.allocate(capture)?
                } else {
                    self.resolve_backdrop(capture, origin, backdrop_inputs, rotated_backdrop)?
                };
                let masks = if filters_coverage || legacy_glass {
                    let mut masks = self.allocate_bundle(r)?;
                    for (sample, surface) in masks.iter_mut().enumerate() {
                        let mask = fill.plane(sample);
                        for y in r.y..r.bottom() {
                            for x in r.x..r.right() {
                                let a = mask.at(x, y);
                                surface.pixels[r.index(x, y).expect("mask")] = Pixel([a; 4]);
                            }
                        }
                    }
                    Some(masks.map(Arc::new))
                } else {
                    None
                };
                if replay.is_none() {
                    if let Some(gradient) = fx.sketch_ramp() {
                        background = crate::sketch_progressive_blur::apply(
                            background,
                            gradient,
                            m,
                            origin,
                            fx.sketch_backdrop_sigma(scale),
                            true,
                            self.compatible,
                            false,
                        )?;
                    } else if let Some(gradient) = fx.gradient_blur.clone() {
                        let radius = fx.radius;
                        let inverse = m.inverse_composed(r)?;
                        let filtered = self.mix_background_endpoints(
                            &background,
                            radius,
                            &gradient,
                            scale,
                            inverse,
                            origin,
                            cropped,
                        )?;
                        background = filtered;
                    } else {
                        let radius = fx.backdrop_radius() * scale;
                        background = if fx.sketch_backdrop {
                            effects::gaussian_backdrop(
                                background.try_clone()?,
                                fx.sketch_backdrop_sigma(scale),
                                self.compatible,
                            )?
                        } else if cropped && !self.compatible {
                            effects::linear_tent_blur(&background, radius, true)?
                        } else if cropped {
                            let right = origin.x + f64::from(capture.w);
                            let covering_frame = self
                                .flush_backdrop_frame
                                .filter(|frame| {
                                    crate::fidelity::full_frame_vector(frame, n)
                                        && frame.render_children().iter().any(|child| child == id)
                                })
                                .and_then(|frame| self.prepared[&frame.id].fill_bounds);
                            let flush = covering_frame.filter(|bounds| {
                                (bounds.x + bounds.width - right).abs() <= 1e-8
                                    && (right.round() - right).abs() <= 1e-8
                            });
                            // The trailing half of a fractional capture texel can
                            // cross a device pixel edge. Retain that edge sample
                            // for the first tap beyond the cropped export surface.
                            // figma and figmaSoftware share the tap. The read stays
                            // at origin + i + 0.5. Exact-frame dither stays on figma.
                            let edge = right.floor();
                            let input = backdrop_inputs[0].rect;
                            let trailing = (self.profile.is_export()
                                && radius > 0.
                                && edge > right - 0.5
                                && edge < right
                                && n.kind == "rectangle"
                                && edge > f64::from(input.x)
                                && edge < f64::from(input.right())
                                && crate::coverage::rectangle(&prepared.fill)
                                    .is_some_and(|b| b[2] == right))
                            .then_some(edge);
                            let dither_frame = covering_frame.filter(|frame| {
                                self.profile.is_device_export()
                                    && (frame.x - frame.x.round()).abs() <= 1e-8
                                    && (frame.y - frame.y.round()).abs() <= 1e-8
                                    && prepared.fill_bounds.is_some_and(|bounds| {
                                        (bounds.x - frame.x).abs() <= 1e-8
                                            && (bounds.y - frame.y).abs() <= 1e-8
                                            && (bounds.width - frame.width).abs() <= 1e-8
                                            && (bounds.height - frame.height).abs() <= 1e-8
                                    })
                            });
                            // Native exports show a blurred edge tail. The right inset and
                            // 1/64 mix are the 2x fit for both radii. The bottom guard is
                            // 15/16 inside the edge and the last row mixes 3/256 of the
                            // outside sample. 13/16 plus 7/256 left three radius-12 pixels
                            // at alpha 248, one code under the measured floor of 249.
                            let bottom = origin.y + f64::from(capture.h);
                            let right_edge = dither_frame.and(flush).map(|_| right);
                            let bottom_edge = dither_frame
                                .filter(|frame| (frame.y + frame.height - bottom).abs() <= 1e-8)
                                .map(|_| bottom);
                            let right_inset = if right_edge.is_some() { 9. / 16. } else { 0.5 };
                            let right_guard = flush
                                .map(|_| right)
                                .or(trailing)
                                .map(|edge| {
                                    self.resolve_backdrop(
                                        Rect::new(0, 0, 1, capture.h),
                                        Point::new(edge - right_inset, origin.y),
                                        backdrop_inputs,
                                        None,
                                    )
                                })
                                .transpose()?;
                            let bottom_guard = bottom_edge
                                .map(|edge| {
                                    let y = edge - 15. / 16.;
                                    let row = self.resolve_backdrop(
                                        Rect::new(0, 0, capture.w, 1),
                                        Point::new(origin.x, y),
                                        backdrop_inputs,
                                        None,
                                    )?;
                                    let corner = right_edge
                                        .map(|x| {
                                            self.resolve_backdrop(
                                                Rect::new(0, 0, 1, 1),
                                                Point::new(x - right_inset, y),
                                                backdrop_inputs,
                                                None,
                                            )
                                        })
                                        .transpose()?;
                                    effects::portable_tent_blur_with_trailing_samples(
                                        row,
                                        radius,
                                        true,
                                        [
                                            corner.as_ref().map(|sample| sample.pixels.as_slice()),
                                            None,
                                        ],
                                    )
                                })
                                .transpose()?;
                            let mut filtered = effects::portable_tent_blur_with_trailing_samples(
                                background,
                                radius,
                                true,
                                [
                                    right_guard.as_ref().map(|column| column.pixels.as_slice()),
                                    bottom_guard.as_ref().map(|row| row.pixels.as_slice()),
                                ],
                            )?;
                            if let Some(frame) = dither_frame {
                                let width = capture.w as usize;
                                if let Some(edge) = right_edge {
                                    let outside = self.resolve_backdrop(
                                        Rect::new(0, 0, 1, capture.h),
                                        Point::new(edge, origin.y),
                                        backdrop_inputs,
                                        None,
                                    )?;
                                    for (row, sample) in filtered
                                        .pixels
                                        .chunks_exact_mut(width)
                                        .zip(outside.pixels.iter())
                                    {
                                        row[width - 1] =
                                            row[width - 1].interpolate(*sample, 1. / 64., true);
                                    }
                                }
                                if let Some(edge) = bottom_edge {
                                    let outside = self.resolve_backdrop(
                                        Rect::new(0, 0, capture.w, 1),
                                        Point::new(origin.x, edge),
                                        backdrop_inputs,
                                        None,
                                    )?;
                                    for (pixel, sample) in filtered
                                        .pixels
                                        .rchunks_exact_mut(width)
                                        .next()
                                        .expect("backdrop bottom row")
                                        .iter_mut()
                                        .zip(outside.pixels.iter())
                                    {
                                        *pixel = pixel.interpolate(*sample, 3. / 256., true);
                                    }
                                }
                                // The complete frame and its crops share one 2x
                                // dither lattice, including internal export tile edges.
                                let x0 = (origin.x - frame.x).round() as i32;
                                let y0 = (origin.y - frame.y).round() as i32;
                                for (y, row) in filtered.pixels.chunks_exact_mut(width).enumerate()
                                {
                                    crate::render_cancellation::checkpoint()?;
                                    for (x, pixel) in row.iter_mut().enumerate() {
                                        let alpha = pixel.0[3];
                                        if alpha == 0. {
                                            continue;
                                        }
                                        // MCP uses its own sine and UNORM rounding. Preserve the
                                        // previous ties-to-even byte conversion for all other profiles.
                                        if self.profile == crate::fidelity::RasterProfile::FigmaMcp
                                        {
                                            *pixel = crate::effects::figma_dithered_pixel(
                                                *pixel,
                                                x0 + x as i32,
                                                y0 + y as i32,
                                                self.profile,
                                            )?;
                                            continue;
                                        }
                                        let noise = crate::figma_gradient::reduced_dither_offset(
                                            x0 + x as i32,
                                            y0 + y as i32,
                                            false,
                                        );
                                        let mut rgba =
                                            pixel.0.map(|value| (value + noise).abs().min(1.));
                                        if alpha == 1. {
                                            rgba[3] = 1.;
                                        }
                                        *pixel = Pixel(rgba).rgba8_quantized();
                                    }
                                }
                            }
                            filtered
                        } else {
                            self.blur_filter(radius).apply(&background)?
                        };
                    }
                    if let Some(controls) = &fx.color_controls {
                        controls.apply_backdrop(
                            &mut background,
                            self.doc.color_management,
                            fx.kind == "glass" && fx.sketch_backdrop,
                        );
                        if fx.sketch_backdrop || fx.sketch_ramp().is_some() {
                            self.clamp_sketch_backdrop_controls(&mut background);
                        }
                    }
                    if legacy_glass {
                        let geometry = self.resolve_effect_planes(
                            masks.as_ref().expect("legacy glass coverage"),
                        )?;
                        background =
                            self.glass_fallback(&background, &geometry, fx, scale, n, glass_tint)?;
                    }
                }
                let sample_x = |x: i32| {
                    (f64::from(x) + 0.5 - origin.x + f64::from(capture.x))
                        .clamp(f64::from(capture.x) + 0.5, f64::from(capture.right()) - 0.5)
                };
                let sample_y = |y: i32| {
                    (f64::from(y) + 0.5 - origin.y + f64::from(capture.y)).clamp(
                        f64::from(capture.y) + 0.5,
                        f64::from(capture.bottom()) - 0.5,
                    )
                };
                if self.compatible && optical.is_none() {
                    // The filtered backdrop is shared. Each coverage plane still
                    // masks and quantizes its own result.
                    for y in r.y..r.bottom() {
                        crate::render_cancellation::checkpoint()?;
                        let sy = sample_y(y);
                        for x in r.x..r.right() {
                            let pixel = background.sample_rgba8(sample_x(x), sy);
                            let index = r.index(x, y).expect("background");
                            for (sample, layer) in layers.iter_mut().enumerate() {
                                layer.pixels[index] =
                                    pixel.opacity(fill.at(sample, x, y)).rgba8_quantized();
                            }
                        }
                    }
                } else {
                    for sample in 0..4 {
                        let optical_surface = optical
                            .map(|(shape, glass)| {
                                if let Some(replay) = &replay {
                                    self.stats.backdrop_reads +=
                                        replay.tiles(r.intersect(self.viewport)).len();
                                    return self.glass_captured(
                                        &background,
                                        replay,
                                        shape,
                                        m,
                                        glass,
                                        (sample, glass_tint),
                                    );
                                }
                                self.glass_plane(
                                    &background,
                                    shape,
                                    m,
                                    glass,
                                    Some(sample),
                                    glass_tint,
                                )
                            })
                            .transpose()?;
                        let background = optical_surface.as_ref().unwrap_or(&background);
                        for y in r.y..r.bottom() {
                            let sy = sample_y(y);
                            for x in r.x..r.right() {
                                let sx = sample_x(x);
                                let coverage = fill.at(sample, x, y);
                                layers[sample].pixels[r.index(x, y).expect("background")] =
                                    if self.compatible {
                                        background
                                            .sample_rgba8(sx, sy)
                                            .opacity(coverage)
                                            .rgba8_quantized()
                                    } else {
                                        background.sample_linear(sx, sy).opacity(coverage)
                                    };
                            }
                        }
                    }
                }

                if filters_coverage {
                    coverage = masks;
                }
            }
        }
        for sample in 0..4 {
            self.sample = Some(sample);
            for paint in n.background_fills() {
                self.paint(
                    n,
                    paint,
                    m,
                    &fill.plane(sample),
                    &mut layers[sample],
                    true,
                    |_, _| 1.,
                )?;
            }
        }
        if has_children && !inherited_tints.is_empty() {
            let quantize = self.compatible && self.doc.color_management.is_none();
            for (pixel, blend) in &inherited_tints {
                for layer in &mut layers {
                    layer.apply_tint(*pixel, blend, quantize);
                }
            }
        }
        if let Some(mask_id) = mask_id {
            let mask_at = mask_index.unwrap_or(0);
            let break_at = break_index.max(mask_at + 1);
            let child_clip = if n.clip { Some(&fill) } else { None };
            // Siblings below the mask stay outside its coverage.
            self.paint_siblings(
                &children[..mask_at],
                &mut layers,
                child_clip,
                geometric,
                None,
            )?;
            // An isolated, still-transparent carrier has no previous pixels
            // to save. Let the mask occupy its four planes until the children
            // are ready; each mask texel is consumed before being overwritten.
            let use_clear_layers = mask_at == 0
                && self.doc.color_management.is_some()
                && !passthrough
                && n.backdrop_effect().is_none()
                && n.background_fills().all(|p| !p.visible);
            let mut masks = if use_clear_layers {
                None
            } else {
                Some(self.allocate_bundle(r)?)
            };
            let target = masks.as_mut().unwrap_or(&mut layers);
            let stencil = !geometric
                && self.png_region
                && self.profile == crate::fidelity::RasterProfile::Figma
                && self
                    .doc
                    .color_management
                    .is_some_and(|s| s.uses_encoded_p3())
                && self.prepared.get(mask_id).is_some_and(|p| {
                    crate::sketch_round::paint_p3_stencil(
                        &self.doc.nodes[mask_id],
                        p.matrix,
                        target,
                    )
                });
            if !stencil {
                self.node_bundle_with_outline(mask_id, target, None, geometric, None, false)?;
            }
            let mut content = self.allocate_bundle(r)?;
            if passthrough && mask_at == 0 {
                for sample in 0..4 {
                    content[sample]
                        .pixels
                        .clone_from_slice(&layers[sample].pixels);
                }
            }
            self.paint_siblings(
                &children[mask_at + 1..break_at],
                &mut content,
                child_clip,
                geometric,
                Some(mask_id),
            )?;
            let luminance = self.doc.nodes[mask_id].mask_type.as_deref() == Some("luminance");
            for sample in 0..4 {
                if let Some(masks) = &masks {
                    if passthrough {
                        layers[sample].interpolate(
                            &content[sample],
                            |x, y| masks[sample].at(x, y).mask_alpha(luminance),
                            self.compatible,
                        );
                    } else {
                        layers[sample].composite(&content[sample], "normal", 1., |x, y| {
                            masks[sample].at(x, y).mask_alpha(luminance)
                        });
                    }
                } else {
                    debug_assert_eq!(layers[sample].rect, content[sample].rect);
                    for (mask, src) in layers[sample]
                        .pixels
                        .iter_mut()
                        .zip(&content[sample].pixels)
                    {
                        let opacity = mask.mask_alpha(luminance);
                        *mask = crate::blend::over_mode(
                            Pixel::default(),
                            src.opacity(opacity),
                            crate::blend::BlendMode::Normal,
                        );
                    }
                }
                if self.compatible {
                    layers[sample].quantize_rgba8();
                }
            }
            // `Ignore Underlying Mask` and every layer above it are no longer
            // clamped by this mask.
            self.paint_siblings(
                &children[break_at..],
                &mut layers,
                child_clip,
                geometric,
                None,
            )?;
        } else if self.profile.is_device_export()
            && let Some(stroke) = n.projected_inset_stroke.as_deref()
        {
            self.paint_projected_inset_stroke(stroke, m, &mut layers)?;
        } else {
            self.paint_siblings(
                n.render_children(),
                &mut layers,
                if n.clip { Some(&fill) } else { None },
                geometric,
                None,
            )?;
        }
        for (i, stroke) in n
            .strokes
            .iter()
            .enumerate()
            .filter(|(_, s)| crate::individual_stroke::stroke_has_ink(n, s))
        {
            let pre_aligned = crate::individual_stroke::weights_for(n, stroke).is_some()
                || prepared.fill.is_empty();
            if !prepared.strokes[i].is_empty() {
                let masks = self.rasterize_bundle(&prepared.strokes[i], r, false)?;
                for sample in 0..4 {
                    self.sample = Some(sample);
                    self.paint(
                        n,
                        &stroke.paint,
                        m,
                        &masks.plane(sample),
                        &mut layers[sample],
                        pre_aligned || !matches!(stroke.align.as_str(), "inside" | "outside"),
                        |x, y| {
                            if pre_aligned {
                                1.
                            } else {
                                match stroke.align.as_str() {
                                    "inside" => fill.at(sample, x, y),
                                    "outside" => 1. - fill.at(sample, x, y),
                                    _ => 1.,
                                }
                            }
                        },
                    )?;
                }
            }
            if let Some(open) = prepared.open_strokes.get(i).filter(|o| !o.is_empty()) {
                let masks = self.rasterize_bundle(open, r, false)?;
                for sample in 0..4 {
                    self.sample = Some(sample);
                    self.paint(
                        n,
                        &stroke.paint,
                        m,
                        &masks.plane(sample),
                        &mut layers[sample],
                        true,
                        |_, _| 1.,
                    )?;
                }
            }
        }
        self.sample = None;
        if !has_children {
            let quantize = self.compatible && self.doc.color_management.is_none();
            for (pixel, blend) in inherited_tints.iter().chain(own_tints.iter()) {
                for layer in &mut layers {
                    layer.apply_tint(*pixel, blend, quantize);
                }
            }
        }
        self.inherited_tints.truncate(tint_depth);
        let raw_coverage = (backdrop.is_some() && coverage.is_none()).then_some(fill);
        let mut planes = layers.map(Arc::new);
        let mut under_shadows = Vec::new();
        if !texture_passthrough && n.effects.iter().any(|e| e.visible) {
            (planes, under_shadows) = self.apply_foreground_coverage(id, planes, &mut coverage)?;
        }
        for (shadow_planes, shadow_blend) in under_shadows.iter().rev() {
            let s_mode = crate::blend::BlendMode::from_name(shadow_blend);
            let s_byte_opacity = self.compatible
                && matches!(
                    s_mode,
                    crate::blend::BlendMode::Normal
                        | crate::blend::BlendMode::Multiply
                        | crate::blend::BlendMode::Screen
                )
                && n.opacity < 1.;
            for sample in 0..4 {
                let source = &shadow_planes[sample];
                let target = &mut targets[sample];
                let region = source.rect.intersect(target.rect);
                for y in region.y..region.bottom() {
                    for x in region.x..region.right() {
                        let opacity = n.opacity as f32 * clip.map_or(1., |m| m.at(sample, x, y));
                        let dst = target.at(x, y);
                        if s_byte_opacity {
                            target.pixels
                                [target.rect.index(x, y).expect("shadow opacity composite")] =
                                dst.over_rgba8_mode(source.at(x, y), opacity, s_mode);
                            continue;
                        }
                        let src = source.at(x, y).opacity(opacity);
                        let value = crate::blend::over_mode(dst, src, s_mode);
                        target.pixels[target.rect.index(x, y).expect("shadow composite")] =
                            if self.compatible {
                                value.rgba8_quantized()
                            } else {
                                value
                            };
                    }
                }
            }
        }
        let blend_mode = crate::blend::BlendMode::from_name(n.composite_blend());
        // Partial opacity, including an alpha mask used as coverage, takes the
        // same UNORM weight as official WebGPU mode 29: round(opacity*65535).
        // Keeping an authored 0.5 exact and quantizing only the final composite
        // is one code above that contract (128 instead of 127 over white).
        let browser_mask = self.profile == crate::fidelity::RasterProfile::FigmaBrowser
            && n.mask
            && matches!(n.mask_type.as_deref(), None | Some("alpha"))
            && n.opacity < 1.
            && blend_mode == crate::blend::BlendMode::Normal
            && backdrop.is_none();
        let byte_opacity = self.compatible
            && !browser_mask
            && matches!(
                blend_mode,
                crate::blend::BlendMode::Normal
                    | crate::blend::BlendMode::Multiply
                    | crate::blend::BlendMode::Screen
            )
            && n.opacity < 1.
            && backdrop.is_none();
        let backdrop_base = backdrop
            .as_ref()
            .and_then(|_| self.clipped_backdrop_base(n));
        for sample in 0..4 {
            let source = &planes[sample];
            let target = &mut targets[sample];
            let region = source.rect.intersect(target.rect);
            for y in region.y..region.bottom() {
                for x in region.x..region.right() {
                    let opacity = n.opacity as f32 * clip.map_or(1., |m| m.at(sample, x, y));
                    let src = source.at(x, y).opacity(opacity);
                    let dst = target.at(x, y);
                    if passthrough {
                        target.pixels[target.rect.index(x, y).expect("pass through")] =
                            dst.interpolate(source.at(x, y), opacity, self.compatible);
                        continue;
                    }
                    if byte_opacity {
                        target.pixels[target.rect.index(x, y).expect("opacity composite")] =
                            dst.over_rgba8_mode(source.at(x, y), opacity, blend_mode);
                        continue;
                    }
                    let mut value = crate::blend::over_mode(dst, src, blend_mode);
                    // A filtered backdrop replaces the covered destination; normal
                    // source-over would count semi-transparent backdrop alpha twice.
                    let alpha = coverage
                        .as_ref()
                        .map(|mask| mask[sample].at(x, y).0[3])
                        .or_else(|| raw_coverage.as_ref().map(|mask| mask.at(sample, x, y)));
                    if let Some(alpha) = alpha {
                        let extra = (alpha * opacity - src.0[3]).max(0.);
                        for c in 0..4 {
                            value.0[c] -= dst.0[c] * extra;
                            if dst.0[3] == 1.
                                && let Some(base) = backdrop_base
                            {
                                value.0[c] += base.0[c] * extra;
                            }
                        }
                    }
                    target.pixels[target.rect.index(x, y).expect("composite")] =
                        if self.compatible && !browser_mask {
                            value.rgba8_quantized()
                        } else {
                            value
                        };
                }
            }
        }

        Ok(())
    }
    fn viewport_hides_outer_shadows(
        &self,
        n: &Node,
        prepared: &crate::geometry_snapshot::Prepared,
        scale: f64,
    ) -> bool {
        if !outer_shadow_hidden_in_fill_interior(self.doc, n, prepared) {
            return false;
        }
        let mut saw_shadow = false;
        for fx in n.effects.iter().filter(|effect| effect.visible) {
            match fx.kind.as_str() {
                "shadow" => {
                    saw_shadow = true;
                    let offset = n.effect_paint_offset(fx, prepared.matrix);
                    if !self.outer_shadow_misses_viewport(fx, scale, offset, prepared) {
                        return false;
                    }
                }
                "inner-shadow" | "blur" | "gaussian-blur" | "motion-blur" | "zoom-blur"
                | "glass" | "texture" | "background-blur" => {
                    return false;
                }
                _ => {}
            }
        }
        saw_shadow
    }
    fn outer_shadow_misses_viewport(
        &self,
        fx: &crate::scene::Effect,
        scale: f64,
        offset: crate::math::Point,
        prepared: &crate::geometry_snapshot::Prepared,
    ) -> bool {
        let sigma = fx.radius * scale / 2.;
        let Ok(radii) = effects::gaussian_box_radii(sigma) else {
            return false;
        };
        let support = radii.into_iter().sum::<u32>() as i32;
        let spread = fx.spread.abs() * scale;
        if !offset.x.is_finite()
            || !offset.y.is_finite()
            || !spread.is_finite()
            || offset.x.abs().ceil() > i32::MAX as f64
            || offset.y.abs().ceil() > i32::MAX as f64
            || spread.ceil() > i32::MAX as f64
        {
            return false;
        }
        let reach = support
            .saturating_add(offset.x.abs().ceil() as i32)
            .saturating_add(offset.y.abs().ceil() as i32)
            .saturating_add(spread.ceil() as i32)
            .saturating_add(2);
        let shape = if prepared.fill_program_bounds.empty() {
            prepared.bounds
        } else {
            prepared.fill_program_bounds
        };
        let interior = shape.expand(-reach);
        let view = self.viewport;
        !interior.empty()
            && view.x >= interior.x
            && view.y >= interior.y
            && view.right() <= interior.right()
            && view.bottom() <= interior.bottom()
    }
    fn uses_figma_shadow_output_grid(&self, radius: f64, spread: f64, inner: bool) -> bool {
        // The frozen SDR reference establishes only a four-output-pixel
        // outer shadow, without spread, on the 2× Figma export grid.
        self.compatible && !inner && radius == 8. && spread == 0. && self.profile.is_device_export()
    }
    fn shadow_mask(
        &self,
        basis: &crate::blend::Surface,
        radius: f64,
        spread: f64,
        inner: bool,
    ) -> Result<crate::blend::Surface, String> {
        if self.uses_figma_shadow_output_grid(radius, spread, inner) {
            return effects::shadow_alpha_output_grid(basis, (radius / 2.) as i32);
        }
        effects::shadow_alpha(basis, self.blur_filter(radius), spread, inner)
    }
    /// Two authored background-blur radii. Each end is that uniform operator;
    /// the segment mixes them. Layer blur keeps the weight-curve composite.
    fn mix_background_endpoints(
        &self,
        source: &crate::blend::Surface,
        radius: f64,
        gradient: &crate::scene::GradientBlurParameters,
        scale: f64,
        inverse: crate::math::Transform,
        origin: crate::math::Point,
        cropped: bool,
    ) -> Result<crate::blend::Surface, String> {
        let r0 = radius * gradient.start_count * scale;
        let r1 = radius * gradient.end_count * scale;
        let portable = if cropped {
            self.compatible
        } else {
            self.compatible && self.doc.color_management.is_none()
        };
        if portable {
            let field = crate::gradient_blur::CompositeField::new(&inverse, gradient);
            return effects::variable_endpoint_tent(source, &field, r0, r1, origin, cropped);
        }
        // Analytic documents have no color management and blur the node rect
        // with a Gaussian of sigma = radius / 2. A cropped non-portable capture
        // stays on the linear tent below. The uncropped Gaussian is the default
        // editor profile, so its ramp has to be that same Gaussian at each end.
        if self.doc.color_management.is_none() && !cropped {
            let projection = crate::gradient_blur::projection(&inverse, gradient);
            return effects::variable_endpoint_gaussian(
                source,
                projection,
                r0 * 0.5,
                r1 * 0.5,
                origin,
            );
        }
        let blur_one = |radius: f64| -> Result<crate::blend::Surface, String> {
            if !(radius > 0.) {
                return source.try_clone();
            }
            if cropped && !self.compatible {
                effects::linear_tent_blur(source, radius, true)
            } else if cropped {
                effects::portable_tent_blur_edge(source, radius, true)
            } else {
                self.blur_filter(radius).apply(source)
            }
        };
        let mut start = blur_one(r0)?;
        if r0 != r1 {
            let end = blur_one(r1)?;
            effects::gradient_endpoint_mix_at(&mut start, &end, &inverse, gradient, origin);
        }
        if self.compatible {
            start.quantize_rgba8();
        }
        Ok(start)
    }
    fn export_backdrop_tile_anchor(&self, id: &str, n: &Node, m: Transform) -> [i32; 2] {
        fn contains(doc: &Document, cur: &str, target: &str) -> bool {
            cur == target
                || doc.nodes.get(cur).is_some_and(|node| {
                    node.children
                        .iter()
                        .any(|child| contains(doc, child, target))
                })
        }
        let root_id = if let Some(parents) = self.parents {
            parents.ancestors(id).last()
        } else {
            self.doc
                .pages
                .iter()
                .flat_map(|page| &page.children)
                .find(|root| root.as_str() != id && contains(self.doc, root, id))
                .map(String::as_str)
        };
        if let Some(root) = root_id.and_then(|root| self.prepared.get(root)) {
            return [
                root.matrix.0[4].floor() as i32,
                root.matrix.0[5].floor() as i32,
            ];
        }
        if let Ok(inv) = n.transform.inverse() {
            let camera = m.concat(inv);
            if camera.0[4].is_finite() && camera.0[5].is_finite() {
                return [camera.0[4].floor() as i32, camera.0[5].floor() as i32];
            }
        }
        [0, 0]
    }
    fn blur_filter(&self, radius: f64) -> effects::BlurFilter {
        if self.doc.color_management.is_some() {
            effects::BlurFilter::LinearTent(radius)
        } else if self.compatible {
            effects::BlurFilter::PortableTent(f64::from(radius as f32))
        } else {
            effects::BlurFilter::Gaussian(radius / 2.)
        }
    }
    fn paint_projected_inset_stroke(
        &mut self,
        stroke: &crate::spatial_material::InsetStroke,
        matrix: Transform,
        layers: &mut [Surface; 4],
    ) -> Result<(), String> {
        let style = &stroke.appearance;
        // The complete silhouette owns alpha. The independently snapped
        // outline of the inner paint only owns the two opaque colors, so
        // neither a shared-edge rounding tie nor a very thin stroke can
        // punch a transparent seam in the partition.
        let mut silhouette = style
            .outline
            .paths()?
            .0
            .flatten(matrix, crate::spatial_curve::PAGE_TOLERANCE)?;
        crate::spatial_material::snap_inset_contours(&mut silhouette);
        let outline = self.rasterize_bundle(
            &silhouette,
            layers[0].rect,
            style.outline.fill_rule == "evenodd",
        )?;
        let rect = outline.rect;
        if rect.empty() {
            return Ok(());
        }
        let mut contours = self
            .prepared
            .get(&stroke.interior)
            .map_or_else(Vec::new, |prepared| prepared.fill.as_ref().clone());
        crate::spatial_material::snap_inset_contours(&mut contours);
        let even_odd = self.doc.nodes[&stroke.interior].fill_even_odd();
        let inner = self.rasterize_bundle(&contours, rect, even_odd)?;
        let convex = crate::spatial_material::ConvexInset::new(&contours);
        let to_pixel = |rgb: [u8; 3]| {
            let [r, g, b] = rgb.map(|value| f32::from(value) / 255.);
            Pixel::rgba(r, g, b, 1.)
        };
        let fill = to_pixel(style.fill);
        let edge = to_pixel(style.stroke);
        let mut previous = Point::default();
        for (sample, (sx, sy)) in crate::fidelity::SAMPLE_OFFSETS.into_iter().enumerate() {
            let mask = if convex.is_none() {
                let shift = Point::new(0.5 - sx, 0.5 - sy);
                for point in contours.iter_mut().flat_map(|c| &mut c.points) {
                    *point = *point + (shift - previous);
                }
                previous = shift;
                let allocation = self
                    .budget
                    .reserve(rect.pixels(), size_of::<f32>(), false)?;
                let mask = self.raster_workspace.area(&contours, rect, even_odd)?;
                Some(AccountedMask {
                    mask,
                    _allocation: allocation,
                })
            } else {
                None
            };
            for y in rect.y..rect.bottom() {
                crate::render_cancellation::checkpoint()?;
                for x in rect.x..rect.right() {
                    if outline.at(sample, x, y) == 0. {
                        continue;
                    }
                    let coverage = if (0..4).all(|plane| outline.at(plane, x, y) == 1.) {
                        if let Some(convex) = &convex {
                            convex.coverage(Point::new(f64::from(x) + sx, f64::from(y) + sy))
                        } else {
                            mask.as_ref().expect("inset area mask").at(x, y)
                        }
                    } else {
                        inner.at(sample, x, y)
                    };
                    let pixel = if coverage <= 0. {
                        edge
                    } else if coverage >= 1. {
                        fill
                    } else {
                        edge.interpolate(fill, coverage, true)
                    };
                    let index = layers[sample]
                        .rect
                        .index(x, y)
                        .expect("projected inset within layer");
                    layers[sample].pixels[index] = pixel;
                }
            }
        }
        // The shared export resolver keeps ties-even. An even half of the four
        // byte-filtered passes, 74.5 at (151, 125), then stays on 74 while the
        // desktop sample is 75. Odd halves such as 7.5 at (148, 73) already
        // agree, so only the disagreeing opaque blocks are rewritten.
        self.lift_projected_inset_average(layers, rect);
        Ok(())
    }

    fn lift_projected_inset_average(&self, layers: &mut [Surface; 4], silhouette: Rect) {
        let layer = layers[0].rect;
        if layers.iter().any(|surface| surface.rect != layer) || silhouette.empty() {
            return;
        }
        let mut y = silhouette.y - silhouette.y.rem_euclid(2);
        let y_end = silhouette.bottom();
        let x_begin = silhouette.x - silhouette.x.rem_euclid(2);
        let x_end = silhouette.right();
        while y + 1 < y_end {
            let mut x = x_begin;
            while x + 1 < x_end {
                if let Some(color) = Self::inset_export_lift(layers, x, y) {
                    let pixel = Pixel::rgba(
                        f32::from(color[0]) / 255.,
                        f32::from(color[1]) / 255.,
                        f32::from(color[2]) / 255.,
                        f32::from(color[3]) / 255.,
                    );
                    for sample in 0..4 {
                        for (dx, dy) in [(0_i32, 0_i32), (1, 0), (0, 1), (1, 1)] {
                            let index = layers[sample]
                                .rect
                                .index(x + dx, y + dy)
                                .expect("inset export block");
                            layers[sample].pixels[index] = pixel;
                        }
                    }
                }
                x += 2;
            }
            y += 2;
        }
    }

    fn inset_export_lift(layers: &[Surface; 4], x: i32, y: i32) -> Option<[u8; 4]> {
        let mut stored = [[Pixel::default(); 4]; 4];
        let mut first = None;
        let mut mixed = false;
        for sample in 0..4 {
            for (corner, (dx, dy)) in [(0_i32, 0_i32), (1, 0), (0, 1), (1, 1)]
                .into_iter()
                .enumerate()
            {
                let Some(index) = layers[sample].rect.index(x + dx, y + dy) else {
                    return None;
                };
                let pixel = layers[sample].pixels[index];
                if pixel.0[3] != 1. {
                    return None;
                }
                mixed |= first.is_some_and(|seen: Pixel| seen != pixel);
                first.get_or_insert(pixel);
                stored[sample][corner] = pixel;
            }
        }
        if !mixed {
            return None;
        }
        let planes = stored.map(|plane| plane.map(|pixel| pixel.straight_rgba8()));
        crate::fidelity::lift_opaque_inset_sample(planes)
    }

    pub(super) fn rasterize_bundle(
        &mut self,
        contours: &[Contour],
        limit: Rect,
        even_odd: bool,
    ) -> Result<AccountedSamples, String> {
        let allocation = self.budget.reserve(limit.pixels(), 1, false)?;
        let masks = self.raster_workspace.samples(contours, limit, even_odd)?;
        Ok(AccountedSamples {
            masks,
            _allocation: allocation,
        })
    }
    fn rasterize(
        &mut self,
        contours: &[Contour],
        limit: Rect,
        even_odd: bool,
    ) -> Result<AccountedMask, String> {
        let allocation = self
            .budget
            .reserve(limit.pixels(), size_of::<f32>(), false)?;
        let mask = if self.coverage_compatible && self.doc.color_management.is_some() {
            self.raster_workspace
                .sample(contours, limit, even_odd, self.sample, false)?
        } else if self.coverage_compatible {
            self.raster_workspace
                .sample(contours, limit, even_odd, self.sample, true)?
        } else {
            self.raster_workspace.area(contours, limit, even_odd)?
        };
        Ok(AccountedMask {
            mask,
            _allocation: allocation,
        })
    }

    pub(super) fn allocate(&mut self, rect: Rect) -> Result<Surface, String> {
        Surface::new_in(rect, &self.budget)
    }
    fn sketch_reduced_rectangle(&self, node: &Node, prepared: &Prepared) -> Option<[f64; 4]> {
        let group = self.sketch_reduced_group?;
        let [sx, b, c, sy, _, _] = prepared.matrix.0;
        if sx != sy
            || !(0.2..=0.5).contains(&sx)
            || b != 0.
            || c != 0.
            || node.kind != "rectangle"
            || node.opacity != 1.
            || node.blend != "normal"
            || node.mask
            || !node.render_children().is_empty()
            || !group.render_children().contains(&node.id)
            || crate::individual_stroke::node_has_visible_stroke(node)
            || node.effects.iter().any(|effect| effect.visible)
        {
            return None;
        }
        let mut fills = node.fills.iter().filter(|paint| paint.visible);
        let fill = fills.next()?;
        if fills.next().is_some()
            || fill.kind != "solid"
            || fill.opacity != 1.
            || fill.blend != "normal"
            || !crate::color::pixel(None, &fill.color, 1.).is_ok_and(|pixel| pixel.0[3] == 1.)
        {
            return None;
        }
        let edges = crate::coverage::rectangle(&prepared.fill)?;
        (edges[2] - edges[0] >= 1. && edges[3] - edges[1] >= 1.).then_some(edges)
    }
    pub(super) fn paint(
        &mut self,
        n: &Node,
        p: &Paint,
        m: Transform,
        mask: &(impl Coverage + Sync),
        layer: &mut Surface,
        unit_extra: bool,
        extra: impl Fn(i32, i32) -> f32,
    ) -> Result<(), String> {
        let basis = layer.rect.intersect(mask.rect());
        self.paint_region(n, p, m, mask, layer, basis, unit_extra, extra)
    }
    fn paint_region(
        &mut self,
        n: &Node,
        p: &Paint,
        m: Transform,
        mask: &(impl Coverage + Sync),
        layer: &mut Surface,
        basis: Rect,
        unit_extra: bool,
        extra: impl Fn(i32, i32) -> f32,
    ) -> Result<(), String> {
        if !p.visible {
            return Ok(());
        }
        let resolved_pattern;
        let p = if p.kind == "pattern" {
            match resolve_pattern_paint(self.doc, p)? {
                Some(resolved) => {
                    resolved_pattern = resolved;
                    &resolved_pattern
                }
                None => return Ok(()),
            }
        } else {
            p
        };
        let blend_mode = crate::blend::BlendMode::from_name(&p.blend);
        let r = layer.rect.intersect(mask.rect());
        let sketch_bitmap = p.kind == "image"
            && self.profile == crate::fidelity::RasterProfile::Analytic
            && crate::interop::sketch_binding(self.doc, n, "sketchSourceBitmap") == Some("true");
        let mut sampler = if sketch_bitmap {
            let motion_axis = crate::paint::sketch_motion_phase_axis(self.doc, n);
            Sampler::with_sketch_bitmap(p, n, m, basis, self.images, true, motion_axis)?
        } else {
            Sampler::new(p, n, m, basis, self.images)?
        }
        .with_sketch_cover_fill_footprint(
            self.profile == crate::fidelity::RasterProfile::Analytic
                && crate::paint::sketch_cover_fill_footprint(self.doc, n, p),
        );
        sampler.prepare_sampled(p, r, !self.compatible)?;
        let solid = sampler.solid();
        let direct_constant = if self.compatible && self.sample.is_some() && p.blend == "normal" {
            p.constant_color()
                .map(|color| {
                    crate::color::pixel(self.doc.color_management, color, p.opacity as f32)
                })
                .transpose()?
        } else {
            None
        };
        let measured_gradient = if self.compatible
            && self.profile.is_export()
            && n.paint_projection.is_none()
            && crate::figma_gradient::supported(p, m)
        {
            self.sample
                .map(|sample| {
                    Ok::<_, String>((
                        crate::figma_gradient::from_paint(p)?,
                        crate::figma_gradient::Coordinates::with_raster(
                            r,
                            m,
                            [n.width, n.height],
                            p,
                            sample,
                            self.profile.is_software(),
                        )?,
                    ))
                })
                .transpose()?
        } else {
            None
        };
        // Analytic coverage is 0 or 1 on the four binary sample planes. An opaque
        // solid replaces the destination wherever coverage is 1, which is the
        // same result as source-over. Only large regions take the run fill:
        // short runs spend the scan on edges and were slower on the Fig zoom-2 frames.
        if !self.compatible
            && unit_extra
            && blend_mode == crate::blend::BlendMode::Normal
            && u64::from(r.w) * u64::from(r.h) >= 160 * 120
        {
            if let Some(src) = solid.filter(|pixel| pixel.0[3] == 1.) {
                self.fill_opaque_solid(mask, layer, r, src);
                return Ok(());
            }
        }
        let quantized_solid = if self.compatible && self.sample.is_some() {
            sampler.solid_rgba8()
        } else {
            None
        };
        let plain = if measured_gradient.is_none()
            && direct_constant.is_none()
            && quantized_solid.is_none()
            && !(self.compatible && self.sample.is_some())
            && u64::from(r.w).saturating_mul(u64::from(r.h)) >= 4096
        {
            sampler.plain_linear_image()
        } else {
            None
        };
        if let Some(plain) = plain {
            return self.paint_plain_image(&plain, m, mask, layer, r, blend_mode, extra);
        }
        // A rotation has no row the two-line window can keep. Load each
        // source-row window once, then sample it. Axis-aligned paints pass
        // through with an empty window and keep the scanline cache.
        let passes = sampler.take_rotated_windows();
        let baseline = [crate::paint::RotatedWindow {
            rect: r,
            y0: 0,
            y1: 0,
        }];
        for window in passes.as_deref().unwrap_or(&baseline) {
            if passes.is_some() {
                sampler.cover_rotated_rows(window.y0, window.y1, &self.budget)?;
            }
            let area = window.rect;
            if unit_extra
                && measured_gradient.is_none()
                && area.w > 0
                && area.h > 0
                && let Some(shared) = sampler.shared_paint()
            {
                let stride = layer.rect.w as usize;
                let y0 = (area.y - layer.rect.y) as usize;
                let x_off = (area.x - layer.rect.x) as usize;
                let width = area.w as usize;
                let height = area.h as usize;
                let end = y0
                    .saturating_mul(stride)
                    .saturating_add(height.saturating_mul(stride));
                if stride > 0 && x_off + width <= stride && end <= layer.pixels.len() {
                    let shaded = std::sync::atomic::AtomicUsize::new(0);
                    let flags = SharedShade {
                        blend_mode,
                        software: self.profile.is_software(),
                        compatible: self.compatible,
                        sample: self.sample,
                        direct_constant,
                        quantized_solid,
                        solid,
                    };
                    let rows = &mut layer.pixels[y0 * stride..end];
                    crate::scanline_parallel::map_rows(rows, stride, |local, row| {
                        let y = area.y + local as i32;
                        let count = shade_shared_row(
                            mask,
                            &shared,
                            &flags,
                            y,
                            area.x,
                            &mut row[x_off..x_off + width],
                        );
                        shaded.fetch_add(count, std::sync::atomic::Ordering::Relaxed);
                        Ok::<(), String>(())
                    })?;
                    self.stats.shaded_pixels += shaded.load(std::sync::atomic::Ordering::Relaxed);
                    continue;
                }
            }
            for y in area.y..area.bottom() {
                for x in area.x..area.right() {
                    let alpha = mask.at(x, y) * extra(x, y);
                    if alpha <= 0. {
                        continue;
                    }
                    if let Some((gradient, coordinates)) = &measured_gradient {
                        let values = coordinates.at(x, y)?;
                        let color = gradient
                            .sample_with_raster(values[0], self.profile.is_software())
                            .map_err(|e| e.to_string())?
                            .map(|v| v * p.opacity as f32);
                        if color[3] == 0. {
                            continue;
                        }
                        let mut source = color.map(|v| (v + values[1]).abs().min(1.));
                        if color[3] == 1. {
                            source[3] = 1.;
                        }
                        let source = if let Some(opacity) = self.post_byte_opacity {
                            let encoded = source.map(crate::figma_sampling::encode_unorm8);
                            encoded.map(|byte| f32::from(byte) / 255. * opacity * alpha)
                        } else {
                            source.map(|v| v * alpha)
                        };
                        let i = layer.rect.index(x, y).expect("gradient paint");
                        if self.profile.is_software() {
                            layer.pixels[i] =
                                Pixel(crate::software_raster::over(layer.pixels[i].0, source));
                            self.stats.shaded_pixels += 1;
                            continue;
                        }
                        let factor = 1. - source[3];
                        layer.pixels[i] = Pixel(std::array::from_fn(|c| {
                            f32::from(crate::figma_sampling::encode_unorm8(
                                layer.pixels[i].0[c]
                                    .mul_add(factor, source[c])
                                    .clamp(0., 1.),
                            )) / 255.
                        }));
                        self.stats.shaded_pixels += 1;
                        continue;
                    }
                    if (0. ..=1.).contains(&alpha)
                        && let Some(source) = direct_constant
                    {
                        let source = source.opacity(alpha);
                        let i = layer.rect.index(x, y).expect("solid paint");
                        if self.profile.is_software() {
                            layer.pixels[i] =
                                Pixel(crate::software_raster::over(layer.pixels[i].0, source.0));
                            self.stats.shaded_pixels += 1;
                            continue;
                        }
                        let factor = 1. - source.0[3];
                        layer.pixels[i] = Pixel(std::array::from_fn(|c| {
                            let value = layer.pixels[i].0[c].mul_add(factor, source.0[c]);
                            f32::from(crate::figma_sampling::encode_unorm8(value.clamp(0., 1.)))
                                / 255.
                        }));
                        self.stats.shaded_pixels += 1;
                        continue;
                    }
                    let pixel = if let Some(pixel) = quantized_solid.filter(|_| alpha == 1.) {
                        pixel
                    } else {
                        let mut pixel = solid
                            .unwrap_or_else(|| {
                                let (sx, sy) = self
                                    .sample
                                    .map_or((0.5, 0.5), |i| crate::fidelity::SAMPLE_OFFSETS[i]);
                                let point = Point::new(x as f64 + sx, y as f64 + sy);
                                if self.compatible && self.sample.is_some() && alpha == 1. {
                                    sampler.at_rgba8(point)
                                } else {
                                    sampler.at(point)
                                }
                            })
                            .opacity(alpha);
                        if self.compatible && self.sample.is_some() {
                            pixel = pixel.rgba8_quantized();
                        }
                        pixel
                    };
                    let i = layer.rect.index(x, y).expect("paint");
                    layer.pixels[i] = crate::blend::over_mode(layer.pixels[i], pixel, blend_mode);
                    if self.compatible {
                        layer.pixels[i] = layer.pixels[i].rgba8_quantized();
                    }
                    self.stats.shaded_pixels += 1;
                }
            }
        }
        Ok(())
    }

    /// Shade an axis-aligned decoded bitmap. Columns and rows are separable, so
    /// a later pan reuses a texel only when its source coordinate bits match.
    fn paint_plain_image(
        &mut self,
        plain: &PlainLinearImage,
        matrix: Transform,
        mask: &impl Coverage,
        layer: &mut Surface,
        area: Rect,
        blend: crate::blend::BlendMode,
        extra: impl Fn(i32, i32) -> f32,
    ) -> Result<(), String> {
        let (sx, sy) = self
            .sample
            .map_or((0.5, 0.5), |index| crate::fidelity::SAMPLE_OFFSETS[index]);
        let phase_x = crate::image_plane::translation_phase(matrix.0[4]);
        let phase_y = crate::image_plane::translation_phase(matrix.0[5]);
        let key = match (phase_x, phase_y) {
            (Some((_, fract_x)), Some((_, fract_y))) => Some(plain.plane_key(fract_x, fract_y)),
            _ => None,
        };
        let width = area.w as usize;
        let columns: Vec<_> = (area.x..area.right())
            .map(|x| plain.x_sample(x as f64 + sx))
            .collect();
        let image = Arc::clone(plain.surface());
        self.image_planes.prune();
        let capture = match (key, phase_x, phase_y) {
            (Some(key), Some((floor_x, _)), Some((floor_y, _))) => area
                .x
                .checked_sub(floor_x)
                .zip(area.y.checked_sub(floor_y))
                .zip(crate::image_plane::cache_pixel_count(area.w, area.h))
                .filter(|(_, count)| {
                    let bytes = count * std::mem::size_of::<Pixel>()
                        + (width + area.h as usize) * std::mem::size_of::<u64>();
                    self.budget.admits(bytes, 0)
                })
                .map(|((x, y), count)| (key, x, y, count)),
            _ => None,
        };
        let mut stored =
            capture.map_or_else(Vec::new, |(_, _, _, count)| Vec::with_capacity(count));
        let mut rows = capture.map_or_else(Vec::new, |_| Vec::with_capacity(area.h as usize));
        let plane = key.as_ref().zip(phase_x).zip(phase_y).and_then(
            |((key, (floor_x, _)), (floor_y, _))| {
                self.image_planes
                    .lookup(&image, key)
                    .map(|p| (p, floor_x, floor_y))
            },
        );
        for y in area.y..area.bottom() {
            let row = plain.y_sample(y as f64 + sy);
            let cache_row = plane.as_ref().and_then(|(plane, floor_x, floor_y)| {
                let iy = y.checked_sub(*floor_y)?;
                Some((plane.row(iy, row.q_bits)?, *floor_x))
            });
            for (i, x) in (area.x..area.right()).enumerate() {
                let color = if let Some((cache_row, floor_x)) = &cache_row {
                    x.checked_sub(*floor_x)
                        .and_then(|ix| cache_row.pixel(ix, columns[i].q_bits))
                        .unwrap_or_else(|| plain.pixel(&columns[i], &row))
                } else {
                    plain.pixel(&columns[i], &row)
                };
                if capture.is_some() {
                    stored.push(color);
                }
                let alpha = mask.at(x, y) * extra(x, y);
                if alpha <= 0. {
                    continue;
                }
                let index = layer.rect.index(x, y).expect("plain image");
                layer.pixels[index] =
                    crate::blend::over_mode(layer.pixels[index], color.opacity(alpha), blend);
                self.stats.shaded_pixels += 1;
            }
            if capture.is_some() {
                rows.push(row.q_bits);
            }
        }
        drop(plane);
        if let Some((key, origin_x, origin_y, _)) = capture {
            self.image_planes.store(
                Arc::clone(&image),
                key,
                origin_x,
                origin_y,
                area.w,
                area.h,
                stored,
                columns.into_iter().map(|column| column.q_bits).collect(),
                rows,
            );
        }
        Ok(())
    }

    fn fill_opaque_solid(
        &mut self,
        mask: &(impl Coverage + Sync),
        layer: &mut Surface,
        r: Rect,
        src: Pixel,
    ) {
        if r.w == 0 || r.h == 0 {
            return;
        }
        let stride = layer.rect.w as usize;
        let y0 = (r.y - layer.rect.y) as usize;
        let x_off = (r.x - layer.rect.x) as usize;
        let width = r.w as usize;
        let height = r.h as usize;
        let end = y0
            .saturating_mul(stride)
            .saturating_add(height.saturating_mul(stride));
        if stride == 0 || x_off + width > stride || end > layer.pixels.len() {
            for y in r.y..r.bottom() {
                let i0 = match layer.rect.index(r.x, y) {
                    Some(index) => index,
                    None => continue,
                };
                let count = fill_opaque_row(mask, y, r.x, &mut layer.pixels[i0..i0 + width], src);
                self.stats.shaded_pixels += count;
            }
            return;
        }
        let shaded = std::sync::atomic::AtomicUsize::new(0);
        let rows = &mut layer.pixels[y0 * stride..end];
        let _ = crate::scanline_parallel::map_rows(rows, stride, |local, row| {
            let count = fill_opaque_row(
                mask,
                r.y + local as i32,
                r.x,
                &mut row[x_off..x_off + width],
                src,
            );
            shaded.fetch_add(count, std::sync::atomic::Ordering::Relaxed);
            Ok::<(), String>(())
        });
        self.stats.shaded_pixels += shaded.load(std::sync::atomic::Ordering::Relaxed);
    }
    fn resolve_effect_planes(&mut self, planes: &[Arc<Surface>; 4]) -> Result<Surface, String> {
        let mut resolved = self.allocate(planes[0].rect)?;
        for (i, pixel) in resolved.pixels.iter_mut().enumerate() {
            if !self.compatible {
                *pixel = Pixel(std::array::from_fn(|c| {
                    planes.iter().map(|p| p.pixels[i].0[c] * 0.25).sum()
                }));
                continue;
            }
            let mut sum = [0_u32; 4];
            for plane in planes {
                for (c, value) in sum.iter_mut().enumerate() {
                    *value += (plane.pixels[i].0[c].clamp(0., 1.) * 255.).round_ties_even() as u32;
                }
            }
            *pixel = Pixel(sum.map(|v| ((v + 2) / 4) as f32 / 255.));
        }
        Ok(resolved)
    }
    fn apply_foreground_coverage(
        &mut self,
        id: &str,
        mut planes: [Arc<Surface>; 4],
        coverage: &mut Option<[Arc<Surface>; 4]>,
    ) -> Result<([Arc<Surface>; 4], Vec<([Arc<Surface>; 4], String)>), String> {
        let n = &self.doc.nodes[id];
        let m = self.prepared[id].matrix;
        let scale = m.max_scale();
        // Later drop shadows sample the content from before any shadow in this
        // chain. They stack underneath; they do not blur the previous shadow.
        let mut shadow_basis = planes.clone();
        let mut silhouette_blurred = false;
        let separate_outer_shadows = n.separates_outer_shadows();
        let mut under_shadows: Vec<([Arc<Surface>; 4], String)> = Vec::new();
        for fx in n
            .effects
            .iter()
            .filter(|e| e.visible && !matches!(e.kind.as_str(), "background-blur" | "glass"))
        {
            if crate::fidelity::sketch_gaussian_identity(self.doc, n, fx) {
                continue;
            }
            if (fx.kind == "blur"
                && !crate::fidelity::layer_blur_active(
                    fx.blur_radius() * scale,
                    self.profile,
                    self.doc.color_management.is_some(),
                    self.interactive_effects,
                ))
                || (fx.kind == "texture" && fx.texture_amount() == 0.)
            {
                shadow_basis = planes.clone();
                continue;
            }
            if fx.kind == "color-controls" {
                let controls = fx.color_controls.as_ref().ok_or("Missing color controls")?;
                if controls.is_identity() {
                    shadow_basis = planes.clone();
                    continue;
                }
                let mut outputs: Vec<Arc<Surface>> = Vec::new();
                for (i, source) in planes.iter().enumerate() {
                    if let Some(previous) = planes[..i].iter().position(|p| Arc::ptr_eq(p, source))
                    {
                        outputs.push(outputs[previous].clone());
                        continue;
                    }
                    let mut output = source.try_clone()?;
                    controls.apply(&mut output, self.doc.color_management);
                    if self.compatible {
                        output.quantize_rgba8();
                    }
                    outputs.push(Arc::new(output));
                }
                planes = outputs
                    .try_into()
                    .map_err(|_| "Invalid color control planes")?;
                shadow_basis = planes.clone();
                continue;
            }
            let shadow_effect = matches!(fx.kind.as_str(), "shadow" | "inner-shadow");
            if matches!(
                fx.kind.as_str(),
                "gaussian-blur" | "motion-blur" | "zoom-blur"
            ) {
                let resolved = self.resolve_effect_planes(&planes)?;
                let kernel = if fx.kind == "motion-blur" {
                    Some(crate::spatial_blur::MotionFilter::for_effect(
                        self.doc,
                        n,
                        fx,
                        m,
                        !self.compatible,
                    )?)
                } else {
                    None
                };
                let sketch_gaussian = (!self.compatible)
                    .then(|| {
                        crate::sketch_layer_gaussian::SketchLayerGaussian::for_effect(
                            self.doc, n, fx, m,
                        )
                    })
                    .flatten();
                let bitmap = sketch_gaussian
                    .as_ref()
                    .map(|plan| plan.source_bitmap(n, self.images))
                    .transpose()?
                    .flatten();
                let compatible = self.compatible;
                let sketch_sdr_png = self.png_region && self.doc.color_management.is_none();
                let filter = |source: &Surface, is_mask: bool| -> Result<Surface, String> {
                    let mut value = if let Some(z) = fx.zoom_blur {
                        crate::zoom_blur::apply_sampled(
                            source,
                            z,
                            m,
                            [n.width, n.height],
                            crate::zoom_blur::sketch_sampling(self.doc, n),
                        )?
                    } else if let Some(kernel) = &kernel {
                        kernel.apply(source)?
                    } else if let Some(sketch_gaussian) = sketch_gaussian
                        .as_ref()
                        .filter(|plan| !is_mask || !plan.reads_bitmap())
                    {
                        sketch_gaussian.apply(source, bitmap.as_deref())?
                    } else if let Some(gradient) = fx.sketch_ramp() {
                        let preserve_sharp = crate::sketch_progressive_blur::sharp_linear_layer(n)
                            && crate::sketch_progressive_blur::layer_edges_on_pixels(
                                [n.width, n.height],
                                m,
                            );
                        let mut filtered = crate::sketch_progressive_blur::apply(
                            source.try_clone()?,
                            gradient,
                            m,
                            Point::default(),
                            fx.radius * scale,
                            false,
                            compatible,
                            preserve_sharp,
                        )?;
                        if !is_mask && sketch_sdr_png {
                            filtered.quantize_rgba8();
                        }
                        filtered
                    } else {
                        effects::gaussian_surface(source, fx.radius * scale, compatible)?
                    };
                    if compatible {
                        value.quantize_rgba8();
                    }
                    Ok(value)
                };
                let out = Arc::new(filter(&resolved, false)?);
                planes = std::array::from_fn(|_| out.clone());
                shadow_basis = planes.clone();
                silhouette_blurred = true;
                if let Some(mask) = coverage {
                    let value = Arc::new(filter(&self.resolve_effect_planes(mask)?, true)?);
                    *mask = std::array::from_fn(|_| value.clone());
                }
            } else if fx.kind == "blur" {
                let resolved = self.resolve_effect_planes(&planes)?;
                // This blur replaces all four source planes and the shadow
                // basis. Release them before allocating the filter's buffers.
                drop(planes);
                drop(shadow_basis);
                silhouette_blurred = true;
                let output = if let Some(g) = &fx.gradient_blur {
                    let inverse = m.inverse_composed(resolved.rect)?;
                    Arc::new(self.mix_background_endpoints(
                        &resolved,
                        fx.radius,
                        g,
                        scale,
                        inverse,
                        Point::default(),
                        false,
                    )?)
                } else {
                    let authored_radius = fx.blur_radius() * scale;
                    let device_blur = effects::DeviceLayerBlur::for_node(
                        n,
                        self.profile,
                        self.compatible && self.doc.color_management.is_none(),
                    );
                    let tent_radius =
                        device_blur.map_or(authored_radius, |plan| plan.radius(authored_radius));
                    let blur_filter = self.blur_filter(tent_radius);
                    Arc::new(if let Some(plan) = device_blur {
                        plan.apply(resolved, authored_radius, &mut self.false_half_fixes)?
                    } else {
                        blur_filter.apply(&resolved)?
                    })
                };
                planes = std::array::from_fn(|_| output.clone());
                shadow_basis = planes.clone();
                if let Some(mask) = coverage {
                    let resolved_mask = self.resolve_effect_planes(mask)?;
                    let filtered = if let Some(g) = &fx.gradient_blur {
                        let inverse = m.inverse_composed(resolved_mask.rect)?;
                        Arc::new(self.mix_background_endpoints(
                            &resolved_mask,
                            fx.radius,
                            g,
                            scale,
                            inverse,
                            Point::default(),
                            false,
                        )?)
                    } else {
                        let authored_radius = fx.blur_radius() * scale;
                        let device_blur = effects::DeviceLayerBlur::for_node(
                            n,
                            self.profile,
                            self.compatible && self.doc.color_management.is_none(),
                        );
                        let tent_radius = device_blur
                            .map_or(authored_radius, |plan| plan.radius(authored_radius));
                        Arc::new(self.blur_filter(tent_radius).apply(&resolved_mask)?)
                    };
                    *mask = std::array::from_fn(|_| filtered.clone());
                }
            } else if shadow_effect {
                let resolved = self.resolve_effect_planes(&shadow_basis)?;
                let inner = fx.kind == "inner-shadow";
                let knock_out = n.knock_out_outer_shadow(fx);
                let paint_alpha = if knock_out || (!inner && fx.show_shadow_behind_node == Some(true) && n.has_visible_fill()) {
                    n.effective_shadow_paint_alpha(self.doc.color_management)
                } else { 1. };
                let geometric_knockout = knock_out
                    && !inner
                    && !silhouette_blurred
                    && paint_alpha == 1.
                    && fx.show_shadow_behind_node == Some(false)
                    && n.has_visible_fill();
                let fill_samples = if geometric_knockout {
                    let fill_contours = self.prepared[id].fill.clone();
                    Some(self.rasterize_bundle(
                        &fill_contours,
                        resolved.rect,
                        n.fill_even_odd() && n.kind != "text",
                    )?)
                } else {
                    None
                };
                let cast_resolved = if let Some(samples) = fill_samples.as_ref() {
                    let mut surface = self.allocate(resolved.rect)?;
                    for y in resolved.rect.y..resolved.rect.bottom() {
                        for x in resolved.rect.x..resolved.rect.right() {
                            let idx = resolved.rect.index(x, y).expect("cast shadow index");
                            let cov = (0..4).map(|s| samples.at(s, x, y)).sum::<f32>() * 0.25;
                            let a = resolved.pixels[idx].0[3].max(cov).clamp(0., 1.);
                            surface.pixels[idx] = Pixel([a; 4]);
                        }
                    }
                    Some(surface)
                } else {
                    None
                };
                let cast_source = cast_resolved.as_ref().unwrap_or(&resolved);
                let shadow_radius = if !self.compatible && self.doc.color_management.is_none() {
                    n.text_shadow_radius(fx, scale)
                } else {
                    fx.blur_radius() * scale
                };
                let alpha = if let Some(alpha) =
                    crate::sketch_shadow_optics::coherent_spread_shadow_alpha(
                        self.doc,
                        n,
                        fx,
                        m,
                        cast_source,
                        if paint_alpha < 1. {
                            effects::BlurFilter::Gaussian(shadow_radius / 2.)
                        } else {
                            self.blur_filter(shadow_radius)
                        },
                        self.coverage_compatible,
                        self.compatible,
                    )? {
                    alpha
                } else if paint_alpha < 1. {
                    effects::sketch_shadow_alpha(
                        &resolved,
                        shadow_radius / 2.,
                        fx.spread * scale,
                        paint_alpha,
                    )?
                } else {
                    self.shadow_mask(cast_source, shadow_radius, fx.spread * scale, inner)?
                };
                let offset = n.effect_paint_offset(fx, m);
                let pointwise = !geometric_knockout
                    && paint_alpha == 1.
                    && fx.radius == 0.
                    && fx.spread == 0.
                    && offset.x.fract() == 0.
                    && offset.y.fract() == 0.;
                // Color alpha and the effect's own opacity multiply. The byte
                // shadow path used to keep only the effect opacity and drop the
                // color's alpha; the linear path already multiplied both.
                let painted =
                    crate::color::pixel(self.doc.color_management, &fx.color, fx.opacity as f32)?;
                let (color, shadow_opacity) = (painted.rgb(), painted.0[3]);
                let mut outputs: Vec<Arc<Surface>> = Vec::with_capacity(4);
                for (i, source) in planes.iter().enumerate() {
                    let silhouette = &shadow_basis[i];
                    if !geometric_knockout
                        && let Some(previous) =
                            planes[..i]
                                .iter()
                                .zip(&shadow_basis)
                                .position(|(p, basis)| {
                                    Arc::ptr_eq(p, source) && Arc::ptr_eq(basis, silhouette)
                                })
                    {
                        outputs.push(outputs[previous].clone());
                        continue;
                    }
                    let shape = if inner || knock_out {
                        silhouette
                    } else {
                        source
                    };
                    let sample = if pointwise {
                        silhouette.as_ref()
                    } else {
                        &alpha
                    };
                    let mut shadow = if !self.compatible {
                        linear_shadow::color(shape, sample, painted, offset.x, offset.y, inner)?
                    } else {
                        effects::color_shadow_rgba8(
                            shape,
                            sample,
                            color,
                            shadow_opacity,
                            offset.x,
                            offset.y,
                            inner,
                        )?
                    };
                    if let Some(samples) = fill_samples.as_ref() {
                        effects::knock_out_shadow_with_coverage(&mut shadow, silhouette, |x, y| {
                            samples.at(i, x, y)
                        });
                    } else if knock_out {
                        effects::knock_out_shadow(&mut shadow, silhouette, paint_alpha);
                    }
                    if self.compatible {
                        shadow.quantize_rgba8();
                    }
                    // Reuse the shadow plane as the composite. A second full
                    // support surface is what a radius-64 export could not admit.
                    let mut output = if inner {
                        let mut output = source.try_clone()?;
                        output.composite_unmasked(&shadow, fx.effective_blend(), 1.);
                        output
                    } else if separate_outer_shadows {
                        shadow
                    } else {
                        shadow.composite_unmasked(source, "normal", 1.);
                        shadow
                    };
                    if self.compatible {
                        output.quantize_rgba8();
                    }
                    outputs.push(Arc::new(output));
                }

                let out_planes: [Arc<Surface>; 4] = outputs
                    .try_into()
                    .map_err(|_| "Invalid effect output count".to_string())?;
                if !inner && separate_outer_shadows {
                    under_shadows.push((out_planes, fx.effective_blend().to_owned()));
                } else {
                    planes = out_planes;
                }
            } else if matches!(fx.kind.as_str(), "noise" | "texture") {
                let mut outputs: Vec<Arc<Surface>> = Vec::new();
                for (i, source) in planes.iter().enumerate() {
                    if let Some(previous) = planes[..i].iter().position(|p| Arc::ptr_eq(p, source))
                    {
                        outputs.push(outputs[previous].clone());
                        continue;
                    }
                    let mut out = if fx.kind == "texture" {
                        if let Some(t) = &fx.texture {
                            crate::material::texture_at(
                                source,
                                fx.texture_amount(),
                                t,
                                m,
                                !self.compatible,
                                [n.width / 2., n.height / 2.],
                            )?
                        } else if self.doc.color_management.is_some() {
                            effects::texture_linear(source, fx.amount * fx.opacity * 2., m)?
                        } else {
                            effects::texture(source, fx.amount * fx.opacity * 2., m)?
                        }
                    } else {
                        source.as_ref().try_clone()?
                    };
                    if fx.kind == "texture" {
                        out = effects::blend_texture(source.as_ref(), out, fx.effective_blend())?;
                    }
                    if fx.kind == "noise" {
                        apply_noise_surface(
                            &mut out,
                            fx,
                            m,
                            self.doc.color_management,
                            self.compatible,
                        )?;
                    }
                    if self.compatible {
                        out.quantize_rgba8();
                    }
                    outputs.push(Arc::new(out));
                }

                planes = outputs
                    .try_into()
                    .map_err(|_| "Invalid procedural planes")?;
                shadow_basis = planes.clone();
            } else {
                return Err(format!("Unsupported sampled effect {}", fx.kind));
            }
        }
        self.stats.effect_layers += 1;
        Ok((planes, under_shadows))
    }
    /// Sharp shadow input is zero outside the unpadded content. The blur still
    /// has to keep one box-pass of intermediate values outside the viewport,
    /// and a later shadow reads the previous shadow. The old layer used the
    /// full effect outset in every direction, which allocated four halo-sized
    /// sample planes for a small rectangle.
    fn shadow_composite_rect(&self, n: &Node, prepared: &Prepared, scale: f64) -> Option<Rect> {
        let shadows: Vec<_> = n
            .effects
            .iter()
            .filter(|e| e.visible && matches!(e.kind.as_str(), "shadow" | "inner-shadow"))
            .collect();
        if shadows.is_empty()
            || n.effects.iter().any(|e| {
                e.visible && !matches!(e.kind.as_str(), "shadow" | "inner-shadow" | "noise")
            })
        {
            return None;
        }
        let spread_factor = if prepared.matrix.0[1] != 0. || prepared.matrix.0[2] != 0. {
            std::f64::consts::SQRT_2
        } else {
            1.
        };
        let own = (n.effect_outset(scale)
            + crate::sketch_shadow_optics::rotated_spread_extra_outset(n, prepared.matrix, scale))
        .ceil() as i32;
        let content = if own > 0 {
            prepared.bounds.expand(-own)
        } else {
            prepared.bounds
        };
        if content.empty() {
            return None;
        }
        let analytic_single = !self.compatible
            && self.doc.color_management.is_none()
            && n.kind != "text"
            && !n.derived_text_paint
            && shadows.len() == 1
            && matches!(shadows[0].kind.as_str(), "shadow" | "inner-shadow");
        let analytic_chain = !self.compatible
            && self.doc.color_management.is_none()
            && n.kind != "text"
            && !n.derived_text_paint;
        // Each shadow blurs the pre-shadow silhouette. A later, smaller
        // shadow must not shrink the box support of an earlier wide one:
        // a display band then loses that wide shadow along its edge.
        // The last shadow's historical pad stays the floor so equal stacks
        // keep the same surface.
        let box_support = |effect: &crate::scene::Effect| -> Option<i32> {
            let sigma = if !self.compatible && self.doc.color_management.is_none() {
                n.text_shadow_radius(effect, scale) / 2.
            } else {
                effect.blur_radius() * scale / 2.
            };
            let boxes = effects::gaussian_box_radii(sigma).ok()?;
            let offset =
                (effect.spread.abs() * spread_factor + effect.x.abs() + effect.y.abs()) * scale;
            if !sigma.is_finite() || !offset.is_finite() {
                return None;
            }
            Some(
                boxes
                    .into_iter()
                    .map(|radius| radius as i32)
                    .sum::<i32>()
                    .saturating_add(offset.ceil() as i32)
                    .saturating_add(2),
            )
        };
        let last_pad = |effect: &crate::scene::Effect| -> Option<i32> {
            let pad = (effect.blur_radius() * 2.
                + effect.spread.abs() * spread_factor
                + effect.x.abs()
                + effect.y.abs())
                * scale;
            pad.is_finite().then_some(pad.ceil() as i32)
        };
        let single_gaussian = shadows.len() == 1
            && ((!self.compatible && self.doc.color_management.is_none())
                || (n.knock_out_outer_shadow(shadows[0])
                    && n.effective_shadow_paint_alpha(self.doc.color_management) < 1.));
        let read = if shadows.len() > 1 {
            let mut read = last_pad(shadows[shadows.len() - 1])?;
            if analytic_chain {
                for effect in &shadows {
                    read = read.max(box_support(effect)?);
                }
            }
            read
        } else if single_gaussian || self.png_frame.is_some() {
            box_support(shadows[0])?
        } else {
            0
        };
        let widen_export = analytic_single
            || (analytic_chain
                && shadows.len() > 1
                && read > last_pad(shadows[shadows.len() - 1]).unwrap_or(0));
        let full = prepared.bounds.intersect(self.extent);
        let mut needed = content.union(self.viewport.expand(read));
        if self.png_frame.is_none()
            && !single_gaussian
            && let [effect] = shadows.as_slice()
        {
            let spread_pad = (effect.spread.abs() * scale).round() as i32;
            if spread_pad > 0 {
                needed = needed.union(content.expand(spread_pad).intersect(full));
            }
            let offset = prepared.matrix.point(Point::new(effect.x, effect.y))
                - prepared.matrix.point(Point::default());
            if offset.x != 0. || offset.y != 0. {
                // Every single-pass tent and output-grid shadow samples the
                // filtered mask at `-offset` before compositing. Retain its
                // bilinear neighbors and complete 2× pairs across all profiles.
                let view = self.viewport;
                let start = Point::new(f64::from(view.x), f64::from(view.y)) - offset;
                let end = Point::new(f64::from(view.right()), f64::from(view.bottom())) - offset;
                let mask_read = Rect::from_points([start, end].into_iter()).expand(2);
                needed = needed.union(mask_read.intersect(full));
            }
        }
        if let Some(mut frame) = self.png_frame {
            // Keep the read margin past the output edge, where an offset tap
            // can still reach it. Equal stacks keep the historical pad, so
            // their export frame does not grow.
            if widen_export {
                frame = frame.expand(read);
            }
            needed = needed.intersect(frame);
        }
        let needed = needed.intersect(self.extent);
        if needed.empty() || needed.pixels() >= full.pixels() {
            None
        } else {
            Some(needed)
        }
    }
    fn group_samples_backdrop(&self, n: &Node) -> bool {
        n.render_children().iter().any(|id| {
            let Some(child) = self.doc.nodes.get(id) else {
                return true;
            };
            if !child.visible || child.opacity <= 0. {
                return false;
            }
            child.backdrop_effect().is_some() || self.group_samples_backdrop(child)
        })
    }
    /// A normal, unclipped group composites with source-over. Painting it onto
    /// the page targets avoids four copies of a child shadow's padded bounds.
    /// Rectangle leaf whose only visible paint is a partial-opacity measured
    /// linear gradient. Group opacity, software export, and opaque gradients
    /// keep the isolated path.
    /// Isolating opacity around one opaque measured linear gradient.
    /// The Chrome phase control quantizes that gradient, then scales the bytes.
    fn direct_isolated_gradient_opacity(&self, n: &Node) -> bool {
        if !self.compatible || !self.profile.is_device_export() {
            return false;
        }
        if !(n.opacity > 0. && n.opacity < 1.)
            || n.blend != "normal"
            || n.mask
            || n.boolean_operation.is_some()
            || n.effects.iter().any(|effect| effect.visible)
            || crate::individual_stroke::node_has_visible_stroke(n)
            || n.fills
                .iter()
                .any(|paint| paint.visible && paint.opacity > 0.)
        {
            return false;
        }
        let children = n.render_children();
        if children.len() != 1 {
            return false;
        }
        let child_id = &children[0];
        let Some(child) = self.doc.nodes.get(child_id) else {
            return false;
        };
        let Some(prepared) = self.prepared.get(child_id) else {
            return false;
        };
        if child.kind != "rectangle"
            || child.opacity != 1.
            || child.blend != "normal"
            || child.mask
            || child.boolean_operation.is_some()
            || !child.children.is_empty()
            || child.effects.iter().any(|effect| effect.visible)
            || crate::individual_stroke::node_has_visible_stroke(child)
        {
            return false;
        }
        let mut visible = child
            .fills
            .iter()
            .filter(|paint| paint.visible && paint.opacity > 0.);
        let Some(paint) = visible.next() else {
            return false;
        };
        visible.next().is_none()
            && paint.blend == "normal"
            && paint.opacity == 1.
            && crate::figma_gradient::supported(paint, prepared.matrix)
    }
    fn paint_group_directly(&self, n: &Node, layer: Rect) -> bool {
        let bytes = layer
            .pixels()
            .saturating_mul(std::mem::size_of::<Pixel>())
            .saturating_mul(4);
        bytes > COMPOSITING_BYTES / 4
            && n.opacity == 1.
            && n.blend == "normal"
            && !n.clip
            && !n.mask
            && n.boolean_operation.is_none()
            && self.doc.mask_child(n).is_none()
            && !n.effects.iter().any(|e| e.visible)
            && n.tint_paint().is_none()
            && self.inherited_tints.is_empty()
            && !self.doc.node_passes_backdrop(n)
            && !self.group_samples_backdrop(n)
            && n.render_children().iter().all(|id| {
                !matches!(
                    self.doc.nodes[id].blend.as_str(),
                    "plus-lighter" | "plus-darker"
                )
            })
    }
    // The regional Gaussian proof is analytic and unmanaged. Unsupported
    // effects and mask subtrees keep their original full-domain evaluation.
    fn local_regional_class(&self, n: &Node) -> RegionalClass {
        if !n.visible || n.opacity <= 0. {
            return RegionalClass {
                bounded: true,
                within: true,
            };
        }
        let backdrop = n.backdrop_effect();
        let bounded = !self.coverage_compatible
            && self.doc.color_management.is_none()
            && !n.mask
            && self.doc.mask_child(n).is_none()
            && n.effects.iter().filter(|e| e.visible).all(|e| {
                backdrop.is_some_and(|b| std::ptr::eq(e, b))
                    && !e.sketch_backdrop
                    && (e.kind != "glass"
                        || (e.glass.is_some() && crate::optics::GlassShape::from_node(n).is_some()))
            });
        RegionalClass {
            bounded,
            within: bounded && backdrop.is_none(),
        }
    }
    fn regional_class(&self, id: &str) -> RegionalClass {
        let n = &self.doc.nodes[id];
        let children = n.render_children();
        if children.is_empty() {
            return self.local_regional_class(n);
        }
        let key = n as *const Node as usize;
        let cached = self.regional_classes.borrow().get(&key).copied();
        if let Some(class) = cached {
            return class;
        }
        let mut class = self.local_regional_class(n);
        if class.bounded && n.visible && n.opacity > 0. {
            let passes = self.doc.node_passes_backdrop(n);
            for child in children {
                let child = self.regional_class(child);
                if !child.bounded {
                    class = RegionalClass {
                        bounded: false,
                        within: false,
                    };
                    break;
                }
                if passes {
                    class.within &= child.within;
                }
            }
        }
        self.regional_classes.borrow_mut().insert(key, class);
        class
    }
    pub(super) fn bounded_node(&self, id: &str) -> bool {
        self.regional_class(id).bounded
    }
    fn regional_children(
        &self,
        children: &[String],
        output: Rect,
    ) -> Result<(Rect, Vec<Rect>), String> {
        if children
            .iter()
            .all(|child| self.regional_class(child).within)
        {
            return Ok((output, vec![output; children.len()]));
        }
        let mut needed = output;
        let mut outputs = Vec::with_capacity(children.len());
        for child in children.iter().rev() {
            outputs.push(needed);
            let (input, _) = self.backdrop_input(child, needed)?;
            needed = needed.union(input);
        }
        outputs.reverse();
        Ok((needed, outputs))
    }
    /// Return the input needed by earlier siblings and this node's Gaussian
    /// capture and sample bounds, excluding its descendants' captures.
    pub(super) fn backdrop_input(
        &self,
        id: &str,
        output: Rect,
    ) -> Result<(Rect, Option<BackdropCapture>), String> {
        let n = &self.doc.nodes[id];
        if !n.visible || n.opacity <= 0. {
            return Ok((output, None));
        }
        let class = self.regional_class(id);
        if !class.bounded {
            return Ok((self.extent, None));
        }
        let Some(p) = self.prepared.get(id) else {
            return Ok((Rect::default(), None));
        };
        let basis = p.bounds.intersect(self.extent);
        let output = output.intersect(basis);
        if output.empty() || class.within {
            return Ok((output, None));
        }
        let (working, _) = self.regional_children(n.render_children(), output)?;
        let working = working.intersect(basis);
        let input = if self.doc.node_passes_backdrop(n) { working } else { output };
        if let Some(fx) = n.backdrop_effect() {
            let resolved = fx.evaluated_glass();
            let samples = if let Some((shape, glass)) =
                crate::optics::GlassShape::from_node(n).zip(resolved.as_ref())
            {
                crate::optics::input_region(basis, working, shape, p.matrix, glass, None)?
            } else {
                working
            };
            let sigma = fx.backdrop_radius() * p.matrix.max_scale() / 2.;
            let support: u32 = effects::gaussian_box_radii(sigma)?.into_iter().sum();
            let capture = samples.expand(support as i32).intersect(basis);
            return Ok((
                input.union(capture),
                Some(BackdropCapture {
                    input: capture,
                    samples,
                }),
            ));
        }
        Ok((input, None))
    }
    fn prefix_index(&self, parent: &str, children: &[String]) -> Option<usize> {
        if self.display_degrade {
            return None;
        }
        let prefix = self.pose_prefix.as_ref()?;
        if prefix.parent != parent || prefix.index == 0 || prefix.index >= children.len() {
            return None;
        }
        (children[prefix.index] == prefix.edited).then_some(prefix.index)
    }
    fn restore_prefix(&mut self, layer: &mut Surface) -> bool {
        let view = self.prefix_view;
        let Some(prefix) = self.pose_prefix.as_ref() else {
            return false;
        };
        let Some(slot) = prefix
            .entries
            .iter()
            .find(|entry| entry.view == view && entry.rect == layer.rect)
        else {
            return false;
        };
        if slot.pixels.len() != layer.pixels.len() {
            return false;
        }
        layer.pixels.copy_from_slice(&slot.pixels);
        true
    }
    fn settled_lock(&self) -> std::sync::MutexGuard<'_, SettledCuts> {
        self.settled_cuts
            .lock()
            .unwrap_or_else(|err| err.into_inner())
    }
    fn publish_settled_cut(&self, parent: &str, index: usize, layer: &Surface) {
        let pixels = layer.pixels.len();
        if pixels == 0
            || pixels > PREFIX_ENTRY_PIXELS
            || pixels != layer.rect.w as usize * layer.rect.h as usize
            || self.display_degrade
        {
            return;
        }
        let add = pixels.saturating_mul(std::mem::size_of::<Pixel>());
        if add > PREFIX_BYTE_LIMIT {
            return;
        }
        let mut cuts = self.settled_lock();
        if cuts.entries.iter().any(|cut| {
            cut.parent == parent
                && cut.index == index
                && cut.view == self.prefix_view
                && cut.rect == layer.rect
        }) {
            return;
        }
        let prefix_bytes = self
            .pose_prefix
            .as_ref()
            .map(|prefix| prefix.bytes)
            .unwrap_or(0);
        while !cuts.entries.is_empty()
            && (cuts.entries.len() >= 24
                || cuts.bytes.saturating_add(prefix_bytes).saturating_add(add) > PREFIX_BYTE_LIMIT)
        {
            let removed = cuts.entries.remove(0);
            cuts.bytes = cuts
                .bytes
                .saturating_sub(removed.pixels.len() * std::mem::size_of::<Pixel>());
        }
        if cuts.bytes.saturating_add(prefix_bytes).saturating_add(add) > PREFIX_BYTE_LIMIT {
            return;
        }
        let mut copy = Vec::new();
        if copy.try_reserve_exact(pixels).is_err() {
            return;
        }
        copy.extend_from_slice(&layer.pixels);
        cuts.bytes += add;
        cuts.entries.push(SettledCut {
            parent: parent.to_owned(),
            index,
            view: self.prefix_view,
            rect: layer.rect,
            pixels: Arc::new(copy),
        });
    }
    /// Highest saved child boundary at or before `edited` for this tile.
    fn restore_settled_cut(
        &self,
        parent: &str,
        edited: usize,
        layer: &mut Surface,
    ) -> Option<usize> {
        let view = self.prefix_view;
        let cuts = self.settled_lock();
        let best = cuts
            .entries
            .iter()
            .filter(|cut| {
                cut.parent == parent
                    && cut.index <= edited
                    && cut.view == view
                    && cut.rect == layer.rect
                    && cut.pixels.len() == layer.pixels.len()
            })
            .max_by_key(|cut| cut.index)?;
        let pixels = Arc::clone(&best.pixels);
        let index = best.index;
        drop(cuts);
        layer.pixels.copy_from_slice(&pixels);
        Some(index)
    }
    fn store_prefix(&mut self, layer: &Surface) {
        let view = self.prefix_view;
        let pixels = layer.pixels.len();
        if pixels == 0
            || pixels > PREFIX_ENTRY_PIXELS
            || pixels != layer.rect.w as usize * layer.rect.h as usize
        {
            return;
        }
        let Some(prefix) = self.pose_prefix.as_mut() else {
            return;
        };
        if let Some(slot) = prefix
            .entries
            .iter_mut()
            .find(|entry| entry.view == view && entry.rect == layer.rect)
        {
            if slot.pixels.len() == pixels {
                Arc::make_mut(&mut slot.pixels).copy_from_slice(&layer.pixels);
            }
            return;
        }
        let add = pixels.saturating_mul(std::mem::size_of::<Pixel>());
        if prefix.entries.len() >= PREFIX_ENTRY_LIMIT
            || prefix.bytes.saturating_add(add) > PREFIX_BYTE_LIMIT
        {
            return;
        }
        let Ok(allocation) = self
            .budget
            .reserve(pixels, std::mem::size_of::<Pixel>(), false)
        else {
            return;
        };
        let mut copy = Vec::new();
        if copy.try_reserve_exact(pixels).is_err() {
            return;
        }
        copy.extend_from_slice(&layer.pixels);
        prefix.bytes += add;
        prefix.entries.push(PrefixEntry {
            view,
            rect: layer.rect,
            pixels: Arc::new(copy),
        });
        self.prefix_allocations.push(allocation);
    }
    fn paint_cached_list(
        &mut self,
        parent: &str,
        children: &[String],
        layer: &mut Surface,
        clip: Option<&Mask>,
        geometric: bool,
    ) -> Result<(), String> {
        if geometric || self.display_degrade {
            for child in children {
                self.node_with_outline(child, layer, clip, geometric)?;
            }
            return Ok(());
        }
        if let Some(index) = self.prefix_index(parent, children) {
            let start = if self.restore_prefix(layer) {
                Some(index)
            } else {
                self.restore_settled_cut(parent, index, layer)
            };
            if let Some(start) = start {
                for child in &children[start..] {
                    self.node_with_outline(child, layer, clip, geometric)?;
                }
                return Ok(());
            }
            for (ordinal, child) in children.iter().enumerate() {
                if ordinal == index {
                    self.store_prefix(layer);
                }
                self.node_with_outline(child, layer, clip, geometric)?;
            }
            return Ok(());
        }
        let mark = settled_cut_index(children.len());
        for (ordinal, child) in children.iter().enumerate() {
            if mark == Some(ordinal) {
                self.publish_settled_cut(parent, ordinal, layer);
            }
            self.node_with_outline(child, layer, clip, geometric)?;
        }
        Ok(())
    }
    fn node_with_outline(
        &mut self,
        id: &str,
        target: &mut Surface,
        clip: Option<&Mask>,
        inherited_outline: bool,
    ) -> Result<(), String> {
        let original_target = target.rect;
        self.node_region(
            id,
            target,
            clip,
            NodeWindow::Full,
            original_target,
            inherited_outline,
        )
    }
    pub(super) fn node_region(
        &mut self,
        id: &str,
        target: &mut Surface,
        clip: Option<&Mask>,
        window: NodeWindow,
        original_target: Rect,
        inherited_outline: bool,
    ) -> Result<(), String> {
        let n = &self.doc.nodes[id];
        let geometric = inherited_outline || n.mask && n.mask_type.as_deref() == Some("outline");
        let outline = n.outline_mask_node(inherited_outline);
        let n = outline.as_ref().unwrap_or(n);
        if !n.visible || n.opacity <= 0. {
            return Ok(());
        }
        if !geometric
            && self.profile == crate::fidelity::RasterProfile::Analytic
            && n.fills.first().is_some_and(|paint| paint.kind == "linear")
            && let Some(prepared) = self.prepared.get(id)
            && let Some(edges) = crate::coverage::rectangle(&prepared.fill)
            && let Some(gradient) = crate::sketch_gradient::SketchGradient::for_node(
                self.doc,
                n,
                prepared.matrix,
                edges,
            )
        {
            self.stats.nodes += usize::from(window.first_visit(original_target));
            let output = match window {
                NodeWindow::Full => None,
                NodeWindow::Regional(rect)
                | NodeWindow::OwnedBackdrop { viewport: rect, .. }
                | NodeWindow::Band(rect) => Some(rect),
            };
            return gradient.composite(target, output, clip);
        }
        #[cfg(not(target_arch = "wasm32"))]
        if matches!(window, NodeWindow::Full)
            && !geometric
            && let Some((domain, rows)) = self.source_group_bands(n, original_target)?
        {
            // The destination stays private until the entire frame succeeds.
            for offset in (0..domain.h).step_by(rows as usize) {
                crate::render_cancellation::checkpoint()?;
                let part = Rect::new(
                    domain.x,
                    domain.y + offset as i32,
                    domain.w,
                    rows.min(domain.h - offset),
                );
                self.node_region(
                    id,
                    target,
                    clip,
                    NodeWindow::Band(part),
                    original_target,
                    geometric,
                )?;
            }
            return Ok(());
        }
        let Some((layer, backdrop_coverage, under_shadows)) =
            self.node_layer(id, target, true, window, original_target, geometric)?
        else {
            return Ok(());
        };
        for (shadow, shadow_blend) in under_shadows.iter().rev() {
            if clip.is_none() {
                target.composite_unmasked(shadow, shadow_blend, n.opacity as f32);
            } else {
                target.composite(shadow, shadow_blend, n.opacity as f32, |x, y| {
                    clip.map_or(1., |m| m.at(x, y))
                });
            }
            if self.compatible {
                target.quantize_rgba8_after_composite(shadow.rect);
            }
        }
        if self.doc.node_passes_backdrop(n) {
            target.interpolate(
                &layer,
                |x, y| n.opacity as f32 * clip.map_or(1., |m| m.at(x, y)),
                self.compatible,
            );
        } else if self.compatible
            && backdrop_coverage.is_none()
            && n.composite_blend() == "normal"
            && n.opacity < 1.
        {
            // The single-layer fast profile must use the same opacity contract
            // as correlated sample planes, including intermediate byte storage.
            target.composite_rgba8(&layer, n.opacity as f32, |x, y| {
                clip.map_or(1., |m| m.at(x, y))
            });
        } else if let Some((coverage, squared_coverage)) = backdrop_coverage {
            let backdrop_base = self.clipped_backdrop_base(n);
            let blend = crate::blend::BlendMode::from_name(n.composite_blend());
            let region = target.rect.intersect(layer.rect);
            for y in region.y..region.bottom() {
                crate::render_cancellation::checkpoint()?;
                for x in region.x..region.right() {
                    let i = target.rect.index(x, y).expect("backdrop copyback");
                    let dst = target.pixels[i];
                    let opacity = n.opacity as f32 * clip.map_or(1., |mask| mask.at(x, y));
                    let src = layer.at(x, y).opacity(opacity);
                    let mut value = crate::blend::over_mode(dst, src, blend);
                    // Replace the covered backdrop. Source-over would leave the
                    // original pixels under a semi-transparent blurred backdrop.
                    let cov = coverage.at(x, y);
                    let bg_cov = if squared_coverage && !self.compatible { cov * cov } else { cov };
                    let extra = (bg_cov * opacity - src.0[3]).max(0.);
                    for c in 0..4 {
                        value.0[c] -= dst.0[c] * extra;
                        if dst.0[3] == 1.
                            && let Some(base) = backdrop_base
                        {
                            value.0[c] += base.0[c] * extra;
                        }
                    }
                    target.pixels[i] = value;
                }
            }
        } else if clip.is_none() {
            target.composite_unmasked(&layer, n.composite_blend(), n.opacity as f32);
        } else {
            target.composite(&layer, n.composite_blend(), n.opacity as f32, |x, y| {
                clip.map_or(1., |m| m.at(x, y))
            });
        }
        if self.compatible {
            // Each composite above wrote exactly target ∩ layer; the rest of
            // the target is already byte-rounded (see Surface).
            target.quantize_rgba8_after_composite(layer.rect);
        }

        Ok(())
    }
    fn node_layer(
        &mut self,
        id: &str,
        target: &mut Surface,
        apply_effects: bool,
        window: NodeWindow,
        original_target: Rect,
        inherited_outline: bool,
    ) -> Result<Option<(Surface, Option<(AccountedMask, bool)>, Vec<(Surface, String)>)>, String> {
        let original = &self.doc.nodes[id];
        let geometric =
            inherited_outline || original.mask && original.mask_type.as_deref() == Some("outline");
        let outline = original.outline_mask_node(inherited_outline);
        let n = outline.as_ref().unwrap_or(original);
        if !n.visible {
            return Ok(None);
        }
        let Some(prepared) = self.prepared.get(id) else {
            return Ok(None);
        };
        // Nonlocal effects read their source/geometry before ancestor clipping.
        // Cropping first creates artificial blur edges AND glass distance-field
        // boundaries, especially when a deep or dispersed lens crosses a frame.
        let filtered = n.effects.iter().any(|e| {
            e.visible
                && matches!(
                    e.kind.as_str(),
                    "blur"
                        | "gaussian-blur"
                        | "motion-blur"
                        | "zoom-blur"
                        | "shadow"
                        | "inner-shadow"
                        | "glass"
                        | "texture"
                )
        });
        let m = prepared.matrix;
        let scale = m.max_scale();
        let shadow_inset =
            !self.compatible && self.viewport_hides_outer_shadows(n, prepared, scale);
        let basis = prepared
            .bounds
            .intersect(if filtered && !shadow_inset {
                self.extent
            } else {
                original_target
            })
            .intersect(if shadow_inset {
                self.viewport
            } else {
                self.extent
            });
        // Preparation can reject a clipped frame without preparing descendants.
        // Do not run dependency planning inside that already-culled subtree.
        if basis.empty() {
            self.stats.culled += usize::from(window.first_visit(original_target));
            return Ok(None);
        }
        let (output, band) = match window {
            NodeWindow::Full => (None, None),
            NodeWindow::Regional(rect) | NodeWindow::OwnedBackdrop { viewport: rect, .. } => {
                (Some(rect), None)
            }
            NodeWindow::Band(rect) => (None, Some(rect)),
        };
        let bounded = output.is_some() && self.bounded_node(id);
        // The reverse painter walk also gives each child its output rectangle.
        // Its inputs are immutable for this node, including through a backdrop
        // pass. Keep the rectangles for the forward paint below.
        let mut child_outputs = None;
        let mut r = if let Some(part) = band {
            basis.intersect(part)
        } else if bounded {
            let (needed, outputs) =
                self.regional_children(n.render_children(), basis.intersect(output.unwrap()))?;
            child_outputs = Some(outputs);
            needed.intersect(basis)
        } else {
            basis
        };
        if self.compact_export_groups
            && !n.render_children().is_empty()
            && !self.doc.node_passes_backdrop(n)
            && !n.mask
            && self.doc.mask_child(n).is_none()
            && n.tint_paint().is_none()
            && n.background_fills().all(|paint| !paint.visible)
            && !crate::individual_stroke::node_has_visible_stroke(n)
            && n.effects.iter().all(|effect| !effect.visible)
        {
            // An unpainted isolated group is transparent outside the union
            // of its children. Keep each child's entire old domain inside
            // the group, including backdrop reads and the actual clip mask.
            r = n
                .render_children()
                .iter()
                .filter_map(|id| self.prepared.get(id))
                .fold(Rect::default(), |used, child| {
                    used.union(child.bounds.intersect(r))
                });
        }
        if outline.is_none() {
            if let Some(needed) = self.shadow_composite_rect(original, prepared, scale) {
                let needed = needed.intersect(basis);
                if !needed.empty() && needed.pixels() < r.pixels() {
                    r = needed;
                }
            }
        }
        if r.empty() {
            self.stats.culled += usize::from(band.is_none());
            return Ok(None);
        }
        self.stats.nodes += usize::from(window.first_visit(basis));
        let mut layer = self.allocate(r)?;
        let passthrough = self.doc.node_passes_backdrop(n);
        if passthrough {
            let overlap = r.intersect(target.rect);
            if !overlap.empty() {
                let row_len = overlap.w as usize;
                let dst_stride = r.w as usize;
                let src_stride = target.rect.w as usize;
                let dst_x0 = (overlap.x - r.x) as usize;
                let src_x0 = (overlap.x - target.rect.x) as usize;
                for y in overlap.y..overlap.bottom() {
                    let dst_start = (y - r.y) as usize * dst_stride + dst_x0;
                    let src_start = (y - target.rect.y) as usize * src_stride + src_x0;
                    layer.pixels[dst_start..dst_start + row_len]
                        .copy_from_slice(&target.pixels[src_start..src_start + row_len]);
                }
            }
        }
        let mut fill = self.rasterize(&prepared.fill, r, n.fill_even_odd() && n.kind != "text")?;
        if let Some(edges) = self.sketch_reduced_rectangle(n, prepared) {
            crate::coverage::sketch_reduced_rectangle_edges(&mut fill.mask, edges, scale);
        }
        let (mut progressive_backdrop, mut has_backdrop) = (false, false);
        if let Some(fx) = n.backdrop_effect().filter(|fx| {
            apply_effects && !(self.display_degrade && effect_exceeds_display_budget(fx, scale, r))
        }) {
            has_backdrop = true;
            let (resolved_glass, glass_tint) = self.glass_state(fx)?;
            if (fx.sketch_backdrop && fx.kind == "background-blur") || fx.sketch_ramp().is_some() {
                let rotated = (!self.compatible)
                    .then(|| {
                        crate::sketch_progressive_blur::RotatedBackdrop::for_node(
                            self.doc, n, fx, m,
                        )
                    })
                    .flatten();
                let color_capture = (self.png_region
                    && self.profile == crate::fidelity::RasterProfile::Analytic
                    && self.doc.color_management.is_none())
                .then(|| {
                    crate::sketch_progressive_blur::RotatedBackdrop::for_color_only(
                        self.doc, n, fx, m,
                    )
                })
                .flatten();
                if let (Some(rot), Some(gradient)) = (rotated, fx.sketch_ramp()) {
                    // Native Sketch captures rotated progressive backdrops into
                    // the rectangle's own local texel grid before Gaussian plate
                    // filtering and bilinearly reconstructs them under the lens
                    // clip (multiplying the backdrop coverage by the layer clip).
                    let sigma = fx.sketch_backdrop_sigma(scale);
                    let reach =
                        crate::sketch_progressive_blur::plate_read_reach(gradient, sigma, true);
                    let local_rect = rot
                        .local_capture_rect(r, reach)
                        .ok_or("Invalid rotated Sketch backdrop capture")?;
                    let mut surface = self.allocate(local_rect)?;
                    let captured = self.png_region
                        && self.profile == crate::fidelity::RasterProfile::Analytic
                        && self.doc.color_management.is_none()
                        && crate::sketch_progressive_blur::capture_rotated_local_scene(
                            self.doc,
                            n,
                            rot,
                            local_rect,
                            self.prefix_view.transparent,
                            &mut surface,
                        );
                    if !captured {
                        for row in 0..local_rect.h {
                            crate::render_cancellation::checkpoint()?;
                            let iy = local_rect.y + row as i32;
                            for column in 0..local_rect.w {
                                let ix = local_rect.x + column as i32;
                                surface.pixels
                                    [row as usize * local_rect.w as usize + column as usize] =
                                    rot.sample_world(ix, iy, target);
                            }
                        }
                    }
                    progressive_backdrop = true;
                    let mut filtered = crate::sketch_progressive_blur::apply(
                        surface,
                        gradient,
                        rot.local_matrix(),
                        Point::default(),
                        sigma,
                        true,
                        self.compatible,
                        false,
                    )?;
                    if let Some(controls) = &fx.color_controls {
                        controls.apply(&mut filtered, self.doc.color_management);
                        self.clamp_sketch_backdrop_controls(&mut filtered);
                    }
                    for py in r.y..r.bottom() {
                        for px in r.x..r.right() {
                            let c = fill.at(px, py);
                            let p = Point::new(f64::from(px) + 0.5, f64::from(py) + 0.5);
                            let sample = if captured {
                                rot.sample_local_cg(p, &filtered)
                            } else {
                                rot.sample_local(p, &filtered)
                            };
                            layer.pixels[r.index(px, py).expect("backdrop coverage")] =
                                sample.opacity(c * c);
                        }
                    }
                } else {
                    // Native Sketch clamps to its frame capture. Capture the
                    // same texel phase in the single-plane analytic painter.
                    let [x, y, w, h] =
                        crate::coverage::backdrop_box(prepared.fill_bounds, self.extent);
                    let capture = Rect::new(0, 0, w as u32, h as u32);
                    let mut surface = self.allocate(capture)?;
                    let compat_rotated = self
                        .compatible
                        .then(|| {
                            crate::sketch_progressive_blur::RotatedBackdrop::for_node(
                                self.doc, n, fx, m,
                            )
                        })
                        .flatten();
                    for row in 0..capture.h {
                        crate::render_cancellation::checkpoint()?;
                        let row_start = row as usize * capture.w as usize;
                        if color_capture.is_none() && compat_rotated.is_none() {
                            target.sample_linear_unit_span(
                                x,
                                y + f64::from(row) + 0.5,
                                &mut surface.pixels[row_start..row_start + capture.w as usize],
                            );
                            continue;
                        }
                        for column in 0..capture.w {
                            let p =
                                Point::new(x + f64::from(column) + 0.5, y + f64::from(row) + 0.5);
                            surface.pixels[row_start + column as usize] =
                                if let Some(capture) = color_capture {
                                    capture.sample_color_only(p, target)
                                } else {
                                    let at = compat_rotated.map_or(p, |capture| capture.sample(p));
                                    target.sample_linear(at.x, at.y)
                                };
                        }
                    }
                    let mut filtered = if let Some(gradient) = fx.sketch_ramp() {
                        progressive_backdrop = compat_rotated.is_some() || color_capture.is_some();
                        crate::sketch_progressive_blur::apply(
                            surface,
                            gradient,
                            m,
                            Point::new(x, y),
                            fx.sketch_backdrop_sigma(scale),
                            true,
                            self.compatible,
                            false,
                        )?
                    } else {
                        effects::gaussian_backdrop(
                            surface,
                            fx.sketch_backdrop_sigma(scale),
                            self.compatible,
                        )?
                    };
                    if let Some(controls) = &fx.color_controls {
                        controls.apply(&mut filtered, self.doc.color_management);
                        self.clamp_sketch_backdrop_controls(&mut filtered);
                    }
                    let square_coverage = !self.compatible && color_capture.is_some();
                    let mut row_samples = vec![Pixel::default(); r.w as usize];
                    for py in r.y..r.bottom() {
                        filtered.sample_linear_clamped_span(
                            r.x,
                            x,
                            0.5,
                            w - 0.5,
                            (f64::from(py) + 0.5 - y).clamp(0.5, h - 0.5),
                            &mut row_samples,
                        );
                        for (i, px) in (r.x..r.right()).enumerate() {
                            let c = fill.at(px, py);
                            let weight = if square_coverage { c * c } else { c };
                            layer.pixels[r.index(px, py).expect("backdrop coverage")] =
                                row_samples[i].opacity(weight);
                        }
                    }
                }
                // Foreground paint, children and their layout keep the usual path.
                self.stats.backdrop_reads += 1;
            } else {
                let frost = crate::optics::GlassShape::from_node(n).and_then(|_| {
                    fx.sketch_frost_aperture(
                        m,
                        crate::coverage::backdrop_box(prepared.fill_bounds, self.extent),
                    )
                });
                let mut blurred = if let Some(aperture) = frost {
                    effects::gaussian_backdrop(
                        effects::copy_region(target, aperture)?,
                        fx.sketch_backdrop_sigma(scale),
                        self.compatible,
                    )?
                } else if let Some(gradient) = fx.gradient_blur.clone() {
                    let radius = fx.radius;
                    let inverse = m.inverse_composed(r)?;
                    let source = effects::copy_region(target, r)?;
                    self.mix_background_endpoints(
                        &source,
                        radius,
                        &gradient,
                        scale,
                        inverse,
                        crate::math::Point::default(),
                        false,
                    )?
                } else if fx.sketch_backdrop && fx.kind == "glass" {
                    // Sketch Liquid Glass uses zero blur for Clear glass (radius == 0)
                    // and full `sketch_backdrop_sigma(scale)` for non-rect frosted glass;
                    // never fall through to Figma's `backdrop_radius() * scale / 2.` (#5149).
                    let sigma = fx.sketch_backdrop_sigma(scale);
                    let copy = if let NodeWindow::OwnedBackdrop { viewport, .. } = window {
                        let destination = effects::copy_region(target, viewport)?;
                        let capture = std::mem::replace(target, destination);
                        effects::copy_region(&capture, r)?
                    } else {
                        effects::copy_region(target, r)?
                    };
                    if sigma > 0. {
                        effects::gaussian_backdrop(copy, sigma, self.compatible)?
                    } else {
                        copy
                    }
                } else if let NodeWindow::OwnedBackdrop { viewport, samples } = window {
                    // Keep the original destination pixels. The reverse pass
                    // proved the full Gaussian boundary and every ray's input.
                    let destination = effects::copy_region(target, viewport)?;
                    let capture = std::mem::replace(target, destination);
                    effects::blur_owned_capture(
                        capture,
                        samples,
                        fx.backdrop_radius() * scale / 2.,
                    )?
                } else if bounded {
                    let samples = if let Some((shape, glass)) =
                        crate::optics::GlassShape::from_node(n).zip(resolved_glass.as_ref())
                    {
                        crate::optics::input_region(basis, r, shape, m, glass, None)?
                    } else {
                        r
                    };
                    effects::gaussian_region(
                        target,
                        basis,
                        samples,
                        fx.backdrop_radius() * scale / 2.,
                    )?
                } else {
                    let copy = effects::copy_region(target, r)?;
                    self.blur_filter(fx.backdrop_radius() * scale)
                        .apply_owned(copy)?
                };
                if let Some(controls) = &fx.color_controls {
                    controls.apply_backdrop(
                        &mut blurred,
                        self.doc.color_management,
                        fx.kind == "glass" && fx.sketch_backdrop,
                    );
                    if fx.sketch_backdrop || fx.sketch_ramp().is_some() {
                        self.clamp_sketch_backdrop_controls(&mut blurred);
                    }
                }
                let background = if let Some((shape, glass)) =
                    crate::optics::GlassShape::from_node(n).zip(resolved_glass.as_ref())
                {
                    let shade = nonzero_coverage_bounds(&fill).unwrap_or(r);
                    let (domain, output) = if bounded
                        && frost.is_none()
                        && !(fx.sketch_backdrop && fx.kind == "glass")
                    {
                        (basis, shade)
                    } else {
                        (blurred.rect, shade.intersect(blurred.rect))
                    };
                    if output.empty() {
                        blurred.new_like(output)?
                    } else {
                        self.glass_region(&blurred, (domain, output), shape, m, glass, glass_tint)?
                    }
                } else if fx.kind == "glass" {
                    let mut geometry = self.allocate(r)?;
                    for y in r.y..r.bottom() {
                        for x in r.x..r.right() {
                            geometry.pixels[r.index(x, y).expect("in-bounds glass geometry")] =
                                Pixel([fill.at(x, y); 4]);
                        }
                    }
                    self.glass_fallback(&blurred, &geometry, fx, scale, n, glass_tint)?
                } else {
                    blurred
                };
                for y in r.y..r.bottom() {
                    for x in r.x..r.right() {
                        layer.pixels[r.index(x, y).expect("in-bounds backdrop")] =
                            background.at(x, y).opacity(fill.at(x, y));
                    }
                }
            }
        }
        for paint in n.background_fills() {
            if bounded || band.is_some() {
                // Mip choice and inverse validation use the same sample domain
                // as the unsplit mask, even on the last partial band.
                let samples = if band.is_some() {
                    crate::raster::clipped_rect(&prepared.fill, basis)?
                } else {
                    basis.intersect(prepared.fill_program_bounds)
                };
                self.paint_region(n, paint, m, &fill, &mut layer, samples, true, |_, _| 1.)?;
            } else {
                self.paint(n, paint, m, &fill, &mut layer, true, |_, _| 1.)?;
            }
        }
        let tint_depth = self.inherited_tints.len();
        let inherited_tints = self.inherited_tints.clone();
        let has_children = !n.render_children().is_empty();
        let own_tints = n
            .tint_paints()
            .map(|paint| {
                crate::color::pixel(
                    self.doc.color_management,
                    &paint.color,
                    paint.opacity as f32,
                )
                .map(|pixel| (pixel, paint.blend.clone()))
            })
            .collect::<Result<Vec<_>, _>>()?;
        if has_children {
            for tint in &own_tints {
                self.inherited_tints.push(tint.clone());
            }
            let quantize = self.compatible && self.doc.color_management.is_none();
            for (pixel, blend) in &inherited_tints {
                layer.apply_tint(*pixel, blend, quantize);
            }
        }
        // Descendants inherit the original bounds separately from the storage
        // band. Masks and pass-through groups read only their own output pixel.
        let render_child =
            |painter: &mut Self, child: &str, surface: &mut Surface, clip: Option<&Mask>| {
                if let Some(part) = band {
                    painter.node_region(
                        child,
                        surface,
                        clip,
                        NodeWindow::Band(part),
                        basis,
                        geometric,
                    )
                } else {
                    painter.node_with_outline(child, surface, clip, geometric)
                }
            };
        let mask_id = self.doc.mask_child(n).map(|m| &m.id);
        let children = n.render_children();
        let mask_at = mask_id.and_then(|id| children.iter().position(|child| child == id));
        let break_at = mask_at.map_or(0, |at| {
            children
                .iter()
                .enumerate()
                .skip(at + 1)
                .find(|(_, child)| {
                    self.doc
                        .nodes
                        .get(*child)
                        .is_some_and(|node| node.mask_chain == Some(crate::scene::MaskChain::Break))
                })
                .map_or(children.len(), |(index, _)| index)
        });
        let child_mask = if n.clip { Some(&*fill) } else { None };
        if let Some(at) = mask_at {
            for child in &children[..at] {
                render_child(self, child, &mut layer, child_mask)?;
            }
        }
        let mut mask_surface = None;
        if let Some(id) = mask_id {
            let mut mask = self.allocate(r)?;
            render_child(self, id, &mut mask, None)?;
            mask_surface = Some(mask);
        }
        if let Some(mask) = &mask_surface {
            let mut content = self.allocate(r)?;
            if passthrough && mask_at == Some(0) {
                content.pixels.clone_from_slice(&layer.pixels);
            }
            for child in &children[mask_at.unwrap_or(0) + 1..break_at] {
                render_child(self, child, &mut content, child_mask)?;
            }
            // Resolve the mask mode once, not with a node lookup per pixel.
            let luminance = mask_id
                .is_some_and(|id| self.doc.nodes[id].mask_type.as_deref() == Some("luminance"));
            if passthrough {
                layer.interpolate(
                    &content,
                    |x, y| mask.at(x, y).mask_alpha(luminance),
                    self.compatible,
                );
            } else {
                layer.composite(&content, "normal", 1., |x, y| {
                    mask.at(x, y).mask_alpha(luminance)
                });
                if self.compatible {
                    layer.quantize_rgba8();
                }
            }
            for child in &children[break_at..] {
                render_child(self, child, &mut layer, child_mask)?;
            }
        } else if !bounded && self.prefix_index(id, n.render_children()).is_some() {
            self.paint_cached_list(id, n.render_children(), &mut layer, child_mask, geometric)?;
        } else if let Some(outputs) = child_outputs {
            let children = n.render_children();
            let edited = (!geometric)
                .then(|| self.prefix_index(id, children))
                .flatten();
            let start = match edited {
                Some(index) if self.restore_prefix(&mut layer) => index,
                Some(index) => self.restore_settled_cut(id, index, &mut layer).unwrap_or(0),
                None => 0,
            };
            let mark = if edited.is_none() && !geometric {
                settled_cut_index(children.len())
            } else {
                None
            };
            for (ordinal, (child, region)) in children.iter().zip(outputs).enumerate().skip(start) {
                if mark == Some(ordinal) {
                    self.publish_settled_cut(id, ordinal, &layer);
                }
                if edited == Some(ordinal) && start == 0 {
                    self.store_prefix(&layer);
                }
                self.node_region(
                    child,
                    &mut layer,
                    child_mask,
                    NodeWindow::Regional(region),
                    basis,
                    geometric,
                )?;
            }
        } else {
            let children = n.render_children();
            let mark = if geometric || band.is_some() {
                None
            } else {
                settled_cut_index(children.len())
            };
            for (ordinal, child) in children.iter().enumerate() {
                if mark == Some(ordinal) {
                    self.publish_settled_cut(id, ordinal, &layer);
                }
                render_child(self, child, &mut layer, child_mask)?;
            }
        }
        for (i, s) in n.strokes.iter().enumerate() {
            let pre_aligned =
                crate::individual_stroke::weights_for(n, s).is_some() || prepared.fill.is_empty();
            if !crate::individual_stroke::stroke_has_ink(n, s) {
                continue;
            }
            if !prepared.strokes[i].is_empty() {
                let mask = self.rasterize(&prepared.strokes[i], r, false)?;
                let paint_basis = if band.is_some() {
                    crate::raster::clipped_rect(&prepared.strokes[i], basis)?
                } else if bounded {
                    basis.intersect(prepared.stroke_program_bounds[i])
                } else {
                    layer.rect.intersect(mask.rect)
                };
                self.paint_region(
                    n,
                    &s.paint,
                    m,
                    &mask,
                    &mut layer,
                    paint_basis,
                    pre_aligned || !matches!(s.align.as_str(), "inside" | "outside"),
                    |x, y| {
                        if pre_aligned {
                            1.
                        } else {
                            match s.align.as_str() {
                                "inside" => fill.at(x, y),
                                "outside" => 1. - fill.at(x, y),
                                _ => 1.,
                            }
                        }
                    },
                )?;
            }
            if let Some(open) = prepared.open_strokes.get(i).filter(|o| !o.is_empty()) {
                let mask = self.rasterize(open, r, false)?;
                let paint_basis = if bounded {
                    basis.intersect(prepared.stroke_program_bounds[i])
                } else {
                    layer.rect.intersect(mask.rect)
                };
                self.paint_region(
                    n,
                    &s.paint,
                    m,
                    &mask,
                    &mut layer,
                    paint_basis,
                    true,
                    |_, _| 1.,
                )?;
            }
        }
        if !has_children {
            let quantize = self.compatible && self.doc.color_management.is_none();
            for (pixel, blend) in inherited_tints.iter().chain(own_tints.iter()) {
                layer.apply_tint(*pixel, blend, quantize);
            }
        }
        self.inherited_tints.truncate(tint_depth);
        let mut shadow_basis: Option<Surface> = None;
        let mut silhouette_blurred = false;
        let separate_outer_shadows = apply_effects && n.separates_outer_shadows();
        let mut under_shadows: Vec<(Surface, String)> = Vec::new();
        let shares_shadow_basis = separate_outer_shadows
            || n.effects
                .iter()
                .filter(|effect| {
                    effect.visible && matches!(effect.kind.as_str(), "shadow" | "inner-shadow")
                })
                .take(2)
                .count()
                == 2;
        for fx in n.effects.iter().filter(|e| apply_effects && e.visible) {
            if crate::fidelity::sketch_gaussian_identity(self.doc, n, fx) {
                continue;
            }
            if self.display_degrade && effect_exceeds_display_budget(fx, scale, r) {
                continue;
            }
            match fx.kind.as_str() {
                "zoom-blur" => {
                    shadow_basis = None;
                    silhouette_blurred = true;
                    layer = crate::zoom_blur::apply_sampled(
                        &layer,
                        fx.zoom_blur.ok_or("Missing zoom parameters")?,
                        m,
                        [n.width, n.height],
                        crate::zoom_blur::sketch_sampling(self.doc, n),
                    )?;
                }
                "gaussian-blur" => {
                    shadow_basis = None;
                    silhouette_blurred = true;
                    let sketch_gaussian = (!self.compatible)
                        .then(|| {
                            crate::sketch_layer_gaussian::SketchLayerGaussian::for_effect(
                                self.doc, n, fx, m,
                            )
                        })
                        .flatten();
                    layer = if let Some(sketch_gaussian) = sketch_gaussian {
                        let bitmap = sketch_gaussian.source_bitmap(n, self.images)?;
                        sketch_gaussian.apply(&layer, bitmap.as_deref())?
                    } else if let Some(gradient) = fx.sketch_ramp() {
                        let preserve_sharp = crate::sketch_progressive_blur::sharp_linear_layer(n)
                            && crate::sketch_progressive_blur::layer_edges_on_pixels(
                                [n.width, n.height],
                                m,
                            );
                        let mut filtered = crate::sketch_progressive_blur::apply(
                            layer,
                            gradient,
                            m,
                            Point::default(),
                            fx.radius * scale,
                            false,
                            self.compatible,
                            preserve_sharp,
                        )?;
                        // Sketch's SDR PNG exposes the native filter's associated
                        // RGBA8 components before converting them to straight RGB.
                        if self.png_region && self.doc.color_management.is_none() {
                            filtered.quantize_rgba8();
                        }
                        filtered
                    } else {
                        effects::gaussian_surface_owned(layer, fx.radius * scale, self.compatible)?
                    };
                }
                "motion-blur" => {
                    shadow_basis = None;
                    silhouette_blurred = true;
                    layer = crate::spatial_blur::MotionFilter::for_effect(
                        self.doc,
                        n,
                        fx,
                        m,
                        !self.compatible,
                    )?
                    .apply(&layer)?;
                }
                "color-controls" => {
                    shadow_basis = None;
                    fx.color_controls
                        .as_ref()
                        .ok_or("Missing color controls")?
                        .apply(&mut layer, self.doc.color_management);
                }
                "shadow" | "inner-shadow" => {
                    let offset = n.effect_paint_offset(fx, m);
                    // The viewport image only keeps viewport pixels. An outer
                    // shadow is painted under an opaque sharp rectangle, so it
                    // cannot change that image when the viewport sits inside
                    // the fill farther than the blur, spread, and offset can
                    // reach. Rounded, sheared, and translucent fills still
                    // show it, and must match a full-frame render.
                    if fx.kind == "shadow"
                        && !self.compatible
                        && outer_shadow_hidden_in_fill_interior(self.doc, n, prepared)
                        && self.outer_shadow_misses_viewport(fx, scale, offset, prepared)
                    {
                        continue;
                    }
                    if shares_shadow_basis && shadow_basis.is_none() {
                        shadow_basis = Some(layer.try_clone()?);
                    }
                    let basis = shadow_basis.as_ref().unwrap_or(&layer);
                    let knock_out = n.knock_out_outer_shadow(fx);
                    let paint_alpha = if knock_out || (fx.kind == "shadow" && fx.show_shadow_behind_node == Some(true) && n.has_visible_fill()) {
                        n.effective_shadow_paint_alpha(self.doc.color_management)
                    } else { 1. };
                    let geometric_knockout = knock_out
                        && fx.kind == "shadow"
                        && !silhouette_blurred
                        && paint_alpha == 1.
                        && fx.show_shadow_behind_node == Some(false)
                        && n.has_visible_fill();
                    let cast_surface = if geometric_knockout {
                        let mut surface = self.allocate(basis.rect)?;
                        for y in basis.rect.y..basis.rect.bottom() {
                            for x in basis.rect.x..basis.rect.right() {
                                let idx = basis.rect.index(x, y).expect("cast shadow index");
                                let a = basis.pixels[idx].0[3].max(fill.at(x, y)).clamp(0., 1.);
                                surface.pixels[idx] = Pixel([a; 4]);
                            }
                        }
                        Some(surface)
                    } else {
                        None
                    };
                    let shadow_source = cast_surface.as_ref().unwrap_or(basis);
                    let mut shadow = if paint_alpha < 1. {
                        let alpha = if let Some(alpha) =
                            crate::sketch_shadow_optics::coherent_spread_shadow_alpha(
                                self.doc,
                                n,
                                fx,
                                m,
                                basis,
                                effects::BlurFilter::Gaussian(fx.radius * scale / 2.),
                                self.coverage_compatible,
                                self.compatible,
                            )? {
                            alpha
                        } else {
                            effects::sketch_shadow_alpha(
                                basis,
                                fx.radius * scale / 2.,
                                fx.spread * scale,
                                paint_alpha,
                            )?
                        };
                        let color = crate::color::pixel(
                            self.doc.color_management,
                            &fx.color,
                            fx.opacity as f32,
                        )?;
                        if self.compatible {
                            effects::color_shadow_rgba8(
                                basis,
                                &alpha,
                                color.rgb(),
                                color.0[3],
                                offset.x,
                                offset.y,
                                false,
                            )?
                        } else {
                            linear_shadow::color(basis, &alpha, color, offset.x, offset.y, false)?
                        }
                    } else if self.compatible {
                        let inner = fx.kind == "inner-shadow";
                        let alpha = if let Some(alpha) =
                            crate::sketch_shadow_optics::coherent_spread_shadow_alpha(
                                self.doc,
                                n,
                                fx,
                                m,
                                shadow_source,
                                self.blur_filter(fx.radius * scale),
                                self.coverage_compatible,
                                self.compatible,
                            )? {
                            alpha
                        } else {
                            self.shadow_mask(
                                shadow_source,
                                fx.radius * scale,
                                fx.spread * scale,
                                inner,
                            )?
                        };
                        let painted = crate::color::pixel(
                            self.doc.color_management,
                            &fx.color,
                            fx.opacity as f32,
                        )?;
                        effects::color_shadow_rgba8(
                            shadow_source,
                            &alpha,
                            painted.rgb(),
                            painted.0[3],
                            offset.x,
                            offset.y,
                            inner,
                        )?
                    } else if let Some(shadow) =
                        crate::sketch_shadow_optics::single_plane_spread_shadow(
                            self.doc,
                            n,
                            fx,
                            m,
                            shadow_source,
                            crate::color::pixel(
                                self.doc.color_management,
                                &fx.color,
                                fx.opacity as f32,
                            )?,
                            self.blur_filter(if self.doc.color_management.is_none() {
                                n.text_shadow_radius(fx, scale)
                            } else {
                                fx.radius * scale
                            }),
                            offset.x,
                            offset.y,
                        )?
                    {
                        shadow
                    } else if separate_outer_shadows && fx.kind == "shadow" {
                        effects::shadow_with_filter(
                            shadow_source,
                            crate::color::pixel(
                                self.doc.color_management,
                                &fx.color,
                                fx.opacity as f32,
                            )?,
                            self.blur_filter(if self.doc.color_management.is_none() {
                                n.text_shadow_radius(fx, scale)
                            } else {
                                fx.radius * scale
                            }),
                            fx.spread * scale,
                            offset.x,
                            offset.y,
                            false,
                        )?
                    } else {
                        effects::shadow_with_filter_for_composite(
                            shadow_source,
                            crate::color::pixel(
                                self.doc.color_management,
                                &fx.color,
                                fx.opacity as f32,
                            )?,
                            self.blur_filter(if self.doc.color_management.is_none() {
                                n.text_shadow_radius(fx, scale)
                            } else {
                                fx.radius * scale
                            }),
                            fx.spread * scale,
                            offset.x,
                            offset.y,
                            fx.kind == "inner-shadow",
                        )?
                    };
                    if geometric_knockout {
                        effects::knock_out_shadow_with_coverage(&mut shadow, basis, |x, y| {
                            fill.at(x, y)
                        });
                    } else if knock_out {
                        effects::knock_out_shadow(&mut shadow, basis, paint_alpha);
                    }
                    if self.compatible {
                        shadow.quantize_rgba8();
                    }
                    if fx.kind == "shadow" {
                        if separate_outer_shadows {
                            under_shadows.push((shadow, fx.effective_blend().to_owned()));
                        } else {
                            let original = layer;
                            layer = shadow;
                            layer.composite_unmasked(&original, "normal", 1.);
                        }
                    } else {
                        layer.composite_unmasked(&shadow, fx.effective_blend(), 1.);
                    }
                }
                "blur" => {
                    shadow_basis = None;
                    silhouette_blurred = true;
                    if let Some(gb) = &fx.gradient_blur {
                        let inverse = m.inverse_composed(r)?;
                        layer = self.mix_background_endpoints(
                            &layer,
                            fx.radius,
                            gb,
                            scale,
                            inverse,
                            Point::default(),
                            false,
                        )?;
                    } else if crate::fidelity::layer_blur_active(
                        fx.radius * scale,
                        self.profile,
                        self.doc.color_management.is_some(),
                        self.interactive_effects,
                    ) {
                        layer = self.blur_filter(fx.radius * scale).apply_owned(layer)?;
                    }
                }
                "texture" => {
                    shadow_basis = None;
                    let textured = if let Some(t) = &fx.texture {
                        crate::material::texture_at(
                            &layer,
                            fx.texture_amount(),
                            t,
                            m,
                            true,
                            [n.width / 2., n.height / 2.],
                        )?
                    } else {
                        effects::texture_linear(&layer, fx.amount * fx.opacity * 2., m)?
                    };
                    layer = effects::blend_texture(&layer, textured, fx.effective_blend())?;
                }
                "noise" => {
                    shadow_basis = None;
                    apply_noise_surface(
                        &mut layer,
                        fx,
                        m,
                        self.doc.color_management,
                        self.compatible,
                    )?;
                }
                "glass" | "background-blur" => {}
                _ => return Err(format!("Unsupported effect {}", fx.kind)),
            }
            if self.compatible {
                layer.quantize_rgba8();
            }
        }
        Ok(Some((
            layer,
            (has_backdrop && !silhouette_blurred).then_some((fill, progressive_backdrop)),
            under_shadows,
        )))
    }
}
