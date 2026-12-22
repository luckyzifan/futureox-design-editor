//! Ordered sample-plane compositor. Matches the browser coherent-sample graph.
//! Sample planes survive nested clips and opacity; filters explicitly resolve
//! them at effect boundaries rather than independently filtering geometry masks.
use crate::device::{Frame, Surface, parameters};
use crate::mask_key::MaskKey;
use futureox_design_kernel::{
    blend::Pixel,
    gpu::{GpuNode, GpuPaint, GpuPath, GpuScene},
    math::{Point, Rect},
    paint::Images,
    scene::{Effect, effect_paint_offset, has_blended_outer_shadow},
    sketch_layer_gaussian::SketchLayerGaussian,
    texture_replay::{SourcePlan, TileOutcome, TilePlan as TextureTilePlan},
};
use foldhash::{HashMap, HashMapExt, HashSet, HashSetExt};
use std::{borrow::Cow, collections::hash_map::Entry};

const BLENDS: [&str; 21] = [
    "normal",
    "multiply",
    "screen",
    "overlay",
    "darken",
    "lighten",
    "color-dodge",
    "color-burn",
    "hard-light",
    "soft-light",
    "difference",
    "exclusion",
    "hue",
    "saturation",
    "color",
    "luminosity",
    "linear-burn",
    "linear-dodge",
    "plus-lighter",
    "sketch-gradient-over",
    "plus-darker",
];
const SKETCH_LAYER_GAUSSIAN_MODE: f32 = 98.;
fn blend(mode: &str) -> Result<f32, String> {
    // Figma's Plus Darker shares linear burn's additive-subtract math, so the
    // authored name maps to the existing shader path instead of a new mode.
    let mode = if mode == "plus-darker" {
        "linear-burn"
    } else {
        mode
    };
    BLENDS
        .iter()
        .position(|m| *m == mode)
        .map(|i| i as f32)
        .ok_or_else(|| format!("Unknown blend mode: {mode}"))
}
fn rgb(scene: &GpuScene, color: &str) -> Result<[f32; 3], String> {
    if let Some(p) = scene.colors.get(color) {
        return Ok([p[0], p[1], p[2]]);
    }
    let p = Pixel::hex(color, 1.)?;
    Ok([p.0[0], p.0[1], p.0[2]])
}
/// Premultiplied working-space glass tint for shader uniform slot 15.
/// Absent, clear or alpha-zero tints upload zeros and leave pixels exact.
fn glass_tint(scene: &GpuScene, fx: &Effect) -> Result<[f32; 4], String> {
    let Some(tint) = fx.glass.as_ref().and_then(|g| g.tint_color()) else {
        return Ok([0.; 4]);
    };
    let straight = if let Some(p) = scene.colors.get(tint) {
        *p
    } else {
        Pixel::hex(tint, 1.)?.0
    };
    let alpha = straight[3];
    Ok([
        straight[0] * alpha,
        straight[1] * alpha,
        straight[2] * alpha,
        alpha,
    ])
}
/// True when the outer shadow may be knocked out by authored fill geometry
/// instead of the rendered layer alpha. Mirrors the CPU `geometric_knockout`
/// gate in `renderer.rs`, including its "no layer filter first" restriction.
fn geometric_shadow(n: &GpuNode, fx: &Effect, inner: bool, silhouette_blurred: bool) -> bool {
    geometric_shadow_gate(
        inner,
        &fx.kind,
        fx.shadow_knockout,
        fx.show_shadow_behind_node,
        silhouette_blurred,
        n.shadow_paint_alpha.is_some(),
        n.fills
            .iter()
            .any(|paint| paint.visible && paint.opacity > 0.),
    )
}
fn geometric_shadow_gate(
    inner: bool,
    kind: &str,
    shadow_knockout: bool,
    show_shadow_behind_node: Option<bool>,
    silhouette_blurred: bool,
    paint_alpha_recovered: bool,
    has_visible_fill: bool,
) -> bool {
    !inner
        && kind == "shadow"
        && shadow_knockout
        && show_shadow_behind_node == Some(false)
        && !silhouette_blurred
        && !paint_alpha_recovered
        && has_visible_fill
}
fn configure_noise_uniforms(
    scene: &GpuScene,
    fx: &Effect,
    u: &mut [f32; 256],
) -> Result<(), String> {
    let Some(np) = &fx.noise else {
        return Ok(());
    };
    let primary_rgb = rgb(scene, &fx.color)?;
    let primary_alpha = if np.mode == "multitone" {
        (fx.opacity as f32).clamp(0., 1.)
    } else {
        (fx.opacity as f32).clamp(0., 1.) * scene.colors.get(&fx.color).map_or(1., |c| c[3])
    };
    let (secondary_rgb, secondary_alpha) = match np.secondary_color.as_deref() {
        Some(sc) => (
            rgb(scene, sc)?,
            fx.opacity as f32 * scene.colors.get(sc).map_or(1., |c| c[3]),
        ),
        None => ([1., 1., 1.], fx.opacity as f32),
    };
    let kind = match np.mode.as_str() {
        "monotone" => 1.,
        "duotone" => 2.,
        _ => 3.,
    };
    let seed = np.seed.unwrap_or(7);
    let blend_code = blend(fx.effective_blend())?;
    u[28..32].copy_from_slice(&[0., primary_rgb[0], primary_rgb[1], primary_rgb[2]]);
    u[32..36].copy_from_slice(&[
        primary_alpha,
        secondary_rgb[0],
        secondary_rgb[1],
        secondary_rgb[2],
    ]);
    u[36..40].copy_from_slice(&[
        secondary_alpha,
        np.noise_size[0] as f32,
        np.noise_size[1] as f32,
        fx.amount.clamp(0., 1.) as f32,
    ]);
    u[44..48].copy_from_slice(&[
        kind,
        (seed & 0xffff) as f32,
        blend_code,
        (seed >> 16) as f32,
    ]);
    Ok(())
}
/// Background/checker uniforms shared by the coherent sample-plane seeds and
/// the SDR fallback. Every plane starts with these exact bytes.
fn seed_parameters(scene: &GpuScene, color: [f32; 3], checker: [f32; 3], u: &mut [f32; 256]) {
    if scene.checkerboard && !scene.transparent {
        u[52..56].copy_from_slice(&[
            checker[0],
            checker[1],
            checker[2],
            scene.checkerboard_size as f32,
        ]);
    }
    u[48..52].copy_from_slice(&[
        color[0],
        color[1],
        color[2],
        if scene.transparent {
            0.
        } else {
            scene.colors.get(&scene.background).map_or(1., |c| c[3])
        },
    ]);
    // Reduce large world pan offsets modulo the dot-grid spacing in f64 before
    // uploading f32 uniforms so high-zoom dot grids stay aligned with CPU (#4948).
    let (grid_vx, grid_vy) = if scene.grid && !scene.transparent && scene.view.zoom > 0.13 {
        let spacing = 32. * scene.view.zoom;
        (
            scene.view.x.rem_euclid(spacing) as f32,
            scene.view.y.rem_euclid(spacing) as f32,
        )
    } else {
        (scene.view.x as f32, scene.view.y as f32)
    };
    u[44..48].copy_from_slice(&[
        grid_vx,
        grid_vy,
        scene.view.zoom as f32,
        f32::from(scene.grid && !scene.transparent),
    ]);
}
/// Test-visible admission predicate for the instanced solid batch.
#[cfg(test)]
fn batchable(scene: &GpuScene, n: &GpuNode) -> bool {
    let mut out = Vec::new();
    leaf_instances(scene, n, true, &mut out).unwrap_or(false)
}
/// First vec4 word of a path's sampled interval program when every coherent
/// sample is classified 0/1 by the shared `sampleCoverage` evaluator. Header 3
/// holds four correlated spans per row and header 4 the sampled rectangle
/// record; the continuous area (0/1) and compact (5) programs keep their
/// fractional masks and ordinary draws. The instanced batch evaluates the same
/// program words at the same sample positions, so batching is byte-exact.
fn area_program_first(scene: &GpuScene, p: &GpuPath) -> Option<u32> {
    let area = p.area.as_ref()?;
    if p.rect.empty() {
        return None;
    }
    let header = *scene.curves.get(area.first as usize * 4)?;
    (header == 3. || header == 4.).then_some(area.first)
}
/// One ordered solid-batch record: either the whole-pixel rectangle test, a
/// sampled interval program, or the legacy winding program (`analytic`).
#[derive(Clone, Copy)]
enum BatchShape {
    Rect {
        bounds: [f32; 4],
        even_odd: bool,
    },
    Area {
        first: u32,
    },
    Winding {
        first: u32,
        count: u32,
        bands: f32,
        even_odd: bool,
    },
}
#[derive(Clone, Copy)]
struct BatchInstance {
    /// Program/geometry rectangle in device coordinates (shape-local origin).
    rect: Rect,
    shape: BatchShape,
    /// Premultiplied byte colour, exactly what the ordinary solid pass stores.
    color: [f32; 4],
}
/// Records for one solid leaf in painter order. A leaf without strokes is one
/// fill record. A leaf whose single centre stroke is fully opaque adds the
/// stroke record: source-over is associative and both intermediates are exact
/// byte bytes, so painting fill then stroke on the transparent layer and
/// merging is the same sequence of byte blends as painting both on the target.
fn leaf_instances(
    scene: &GpuScene,
    n: &GpuNode,
    sampled_areas: bool,
    out: &mut Vec<BatchInstance>,
) -> Result<bool, String> {
    let start = out.len();
    let simple = n.opacity == 1.
        && n.blend == "normal"
        && !n.passthrough
        && n.children.is_empty()
        && n.effects.is_empty()
        && n.tint.is_none()
        && n.tints.is_empty()
        && n.fills.len() == 1
        && n.fills[0].visible
        && n.fills[0].kind == "solid"
        && n.fills[0].blend == "normal"
        && n.fills[0].opacity == 1.
        && !n.fills[0].figma_gradient
        && n.fills[0].stops.len() <= 32;
    if !simple {
        // A stroke-only leaf owns no fill mask; its single centre outline is a
        // sampled interval program painted straight over the destination.
        if n.opacity != 1.
            || n.blend != "normal"
            || n.passthrough
            || !n.children.is_empty()
            || !n.effects.is_empty()
            || n.tint.is_some()
            || !n.tints.is_empty()
            || !n.fills.is_empty()
            || n.strokes.len() != 1
            || n.mask_id.is_some()
        {
            return Ok(false);
        }
        let stroke = &n.strokes[0];
        if !sampled_areas
            || stroke.align != "center"
            || stroke.paint.kind != "solid"
            || stroke.paint.blend != "normal"
            || stroke.paint.constant_color().is_none()
        {
            return Ok(false);
        }
        let Some(first) = area_program_first(scene, &stroke.path) else {
            return Ok(false);
        };
        let color = futureox_design_kernel::paint::solid_rgba8(
            &stroke.paint.color,
            stroke.paint.opacity as f32,
        )?
        .0;
        // A translucent stroke layers through the mask pipeline's rounded
        // alpha multiply, which does not reproduce the premultiplied bytes at
        // partial coherent coverage (measured: blue 90 vs 85 at alpha 48).
        // Only a fully opaque stroke replaces the layer with identical bytes.
        if color[3] != 1. {
            return Ok(false);
        }
        out.push(BatchInstance {
            rect: stroke.path.rect,
            shape: BatchShape::Area { first },
            color,
        });
        return Ok(true);
    }
    let paint = &n.fills[0];
    let fill_shape = if let Some(bounds) = rect_box(scene, n) {
        BatchShape::Rect {
            bounds,
            even_odd: n.fill.rule == "evenodd",
        }
    } else if sampled_areas && let Some(first) = area_program_first(scene, &n.fill) {
        BatchShape::Area { first }
    } else if let Some(a) = &n.fill.analytic {
        BatchShape::Winding {
            first: a.first,
            count: a.count,
            bands: a.bands.map_or(-1., |b| b as f32),
            even_odd: n.fill.rule == "evenodd",
        }
    } else {
        return Ok(false);
    };
    let fill_color =
        futureox_design_kernel::paint::solid_rgba8(&paint.color, paint.opacity as f32)?.0;
    out.push(BatchInstance {
        rect: n.fill.rect,
        shape: fill_shape,
        color: fill_color,
    });
    // One opaque centre stroke on top keeps the ordinary layer sequence
    // byte-identical: the stroke's exact bytes replace the layer, so the
    // intermediate quantisation cannot change the final merge.
    if !n.strokes.is_empty() {
        if !sampled_areas || n.strokes.len() != 1 || n.mask_id.is_some() {
            out.truncate(start);
            return Ok(false);
        }
        let stroke = &n.strokes[0];
        let opaque = stroke.align == "center"
            && stroke.paint.kind == "solid"
            && stroke.paint.blend == "normal"
            && stroke.paint.constant_color().is_some();
        let stroke_color = if opaque {
            futureox_design_kernel::paint::solid_rgba8(
                &stroke.paint.color,
                stroke.paint.opacity as f32,
            )?
            .0
        } else {
            [0.; 4]
        };
        let Some(first) = opaque
            .then(|| area_program_first(scene, &stroke.path))
            .flatten()
        else {
            out.truncate(start);
            return Ok(false);
        };
        // The transparent layer is 8-bit; only a premultiplied alpha of exactly
        // one replaces it with the same bytes the batch writes.
        if stroke_color[3] != 1. {
            out.truncate(start);
            return Ok(false);
        }
        out.push(BatchInstance {
            rect: stroke.path.rect,
            shape: BatchShape::Area { first },
            color: stroke_color,
        });
    }
    Ok(true)
}
/// Local rectangle edges of a mask whose stored program is the four-sample
/// rectangle record (`AreaProgram::samples_at_rect`) with whole-device-pixel
/// edges. The instanced shader tests the same four sample offsets directly, and
/// for integer edges its f32 compare answers exactly like the program's exact
/// binary64 compare: every remainder word is zero and the edges reduce to the
/// integer floor/up offsets. Any fractional edge keeps the mask's exact
/// analytic compare, so those leaves keep their ordinary draws.
fn rect_box(scene: &GpuScene, n: &GpuNode) -> Option<[f32; 4]> {
    let paint = n.fills.first()?;
    if paint.kind != "solid" || paint.opacity != 1. {
        return None;
    }
    let area = n.fill.area.as_ref()?;
    if area.count != 7 {
        return None;
    }
    let rect = n.fill.rect;
    let base = area.first as usize * 4;
    let words = scene.curves.get(base..base + 28)?;
    // Header 4 is the sampled rectangle program. Headers 0/1/3/5 carry
    // continuous coverage or general scanlines and must keep their masks.
    if words[0] != 4. || words[2] != rect.w as f32 || words[3] != rect.h as f32 {
        return None;
    }
    if words[12..28].iter().any(|word| *word != 0.) {
        return None;
    }
    let bounds = [
        words[4] + words[6],
        words[8] + words[10],
        words[5] + words[7],
        words[9] + words[11],
    ];
    (bounds[0] >= 0.
        && bounds[1] >= 0.
        && bounds[2] > bounds[0]
        && bounds[3] > bounds[1]
        && bounds[2] <= rect.w as f32
        && bounds[3] <= rect.h as f32
        && bounds.iter().all(|v| v.abs() <= 16_777_216.))
    .then_some(bounds)
}
pub(crate) fn render(
    frame: &mut Frame<'_>,
    scene: &GpuScene,
    decoder: &mut Images,
    mips: bool,
    atlas: bool,
) -> Result<(Surface, u32, u32), String> {
    if scene.nodes.values().any(|n| n.texture_replay.is_some())
        && (scene.float_compositing || !scene.coherent_samples)
    {
        return Err("Texture replay requires bounded SDR sample planes".into());
    }
    let mut c = Compositor {
        frame,
        scene,
        masks: HashMap::new(),
        images: HashMap::new(),
        image_dims: HashMap::new(),
        image_slots: HashMap::new(),
        mips,
        blur_kernels: HashMap::new(),
        certified_blur_kernels: HashMap::new(),
        motion_kernels: HashMap::new(),
        zoom_kernels: HashMap::new(),
        image_grids: HashMap::new(),
        gradient_grids: HashMap::new(),
        texture_math: None,
        texture_lookups: HashMap::new(),
        blur_fixes: Vec::new(),
        inherited_tints: Vec::new(),
    };
    decoder.set_color_settings(scene.color_management);
    // Collect the unique (asset, level) entries the scene samples, then
    // allocate residency once: float scenes may shelf-pack small levels into
    // zero-padded atlas pages (byte scenes keep standalone textures because
    // their inline-coordinate branches address textures directly). Each URI's
    // dimensions are resolved once per compose; plain level-zero keys borrow
    // from the scene until a texture is uploaded to device residency.
    let mut wanted: Vec<(
        Cow<'_, str>,
        u32,
        &str,
        Option<futureox_design_kernel::image_adjust::ImageAdjust>,
    )> = Vec::new();
    let mut seen: HashSet<Cow<'_, str>> = HashSet::new();
    for n in scene.nodes.values() {
        for p in n.fills.iter().chain(n.strokes.iter().map(|s| &s.paint)) {
            if p.kind != "image" {
                continue;
            }
            let uri = p.image.as_deref().ok_or("Missing image")?;
            let dims = match c.image_dims.entry(uri) {
                Entry::Occupied(entry) => *entry.get(),
                Entry::Vacant(entry) => {
                    let base = decoder.image(uri)?;
                    *entry.insert([base.rect.w, base.rect.h])
                }
            };
            let level = c.paint_level(n, p, dims);
            let adjust = image_adjust_tag(p.adjust.as_ref());
            let key = image_key(uri, level, adjust.as_deref());
            if !seen.contains(key.as_ref()) {
                seen.insert(key.clone());
                wanted.push((key, level, uri, p.adjust));
            }
        }
    }
    drop(seen);
    for (key, level, uri, adjust) in &wanted {
        // Device-resident images skip both the decode and the CPU→GPU upload
        // on every subsequent compose (IOSurface-style asset residency).
        if let Some(resident) = c.frame.persistent_surface(key) {
            c.images.insert(key.clone(), resident);
            continue;
        }
        let source = decoder.image_at_selected_level(uri, *level)?;
        // Apply authored image adjustments to the decoded storage domain before
        // upload, exactly like the hosted renderer's texture bake. The CPU
        // adjusts premultiplied samples with the same ImageAdjust core.
        let baked = adjust.filter(|a| !a.is_identity()).map(|a| {
            adjusted_image_pixels(
                &source,
                &a,
                scene.color_management.is_some_and(|s| !s.uses_encoded_p3()),
            )
        });
        let pixels: &[Pixel] = baked.as_deref().unwrap_or(source.pixels.as_slice());
        let small = source.rect.w <= ATLAS_MAX_IMAGE && source.rect.h <= ATLAS_MAX_IMAGE;
        if atlas && scene.float_compositing && small {
            continue;
        }
        if scene.float_compositing {
            if let Some(bytes) = futureox_design_kernel::native_accel::pixel_le_bytes(pixels) {
                let out = c.frame.upload_persistent(key, source.rect, bytes, true)?;
                c.images.insert(key.clone(), out);
            } else {
                let mut bytes = Vec::with_capacity(pixels.len() * 16);
                for pixel in pixels {
                    crate::device::extend_floats(&mut bytes, &pixel.0);
                }
                let out = c.frame.upload_persistent(key, source.rect, &bytes, true)?;
                c.images.insert(key.clone(), out);
            }
        } else {
            let bytes: Vec<u8> = pixels
                .iter()
                .flat_map(|p| {
                    p.rgba8_quantized()
                        .0
                        .map(|c| (c * 255.).round_ties_even() as u8)
                })
                .collect();
            let out = c.frame.upload_persistent(key, source.rect, &bytes, false)?;
            c.images.insert(key.clone(), out);
        }
    }
    if atlas && scene.float_compositing {
        let packable: Vec<(
            Cow<'_, str>,
            Option<futureox_design_kernel::image_adjust::ImageAdjust>,
        )> = wanted
            .iter()
            .filter(|(_, level, uri, _)| {
                c.image_dims.get(*uri).is_some_and(|&dims| {
                    let [width, height] =
                        futureox_design_kernel::image_mipmap::level_dimensions(dims, *level);
                    width <= ATLAS_MAX_IMAGE && height <= ATLAS_MAX_IMAGE
                })
            })
            .map(|(key, _, _, adjust)| (key.clone(), *adjust))
            .collect();
        pack_atlas_pages(
            &mut c,
            decoder,
            &packable,
            scene.color_management.is_some_and(|s| !s.uses_encoded_p3()),
        )?;
    }
    let color = rgb(scene, &scene.background)?;
    let checker = rgb(scene, "#eeeeee")?;
    let mut planes = if scene.coherent_samples && !scene.float_compositing {
        // Byte coherent frames seed all four sample planes with identical
        // content; one MRT pass stores exactly what the four single-plane
        // seed draws wrote.
        c.frame.run_planes(12., scene.extent, |u| {
            seed_parameters(scene, color, checker, u);
        })?
    } else {
        let mut planes = Vec::new();
        for _ in 0..if scene.coherent_samples { 4 } else { 1 } {
            planes.push(c.frame.run(12., scene.extent, &[], |u| {
                seed_parameters(scene, color, checker, u);
            })?);
        }
        planes
    };
    if scene.coherent_samples {
        planes = c.draw_list(&scene.roots, planes, None, 0)?;
    } else {
        planes[0] = c.draw_scalar(&scene.roots, planes[0], None, 0)?;
    }
    let (mut output, width, height) = if let Some(p) = &scene.resolve {
        let r = Rect::new(0, 0, p.width, p.height);
        (
            c.frame.run(
                if scene.coherent_samples { 24. } else { 21. },
                r,
                &planes,
                |u| {
                    u[36..39].copy_from_slice(&[
                        p.offset_x as f32,
                        p.offset_y as f32,
                        p.scale as f32,
                    ]);
                    u[39] = f32::from(p.software_color_coverage);
                },
            )?,
            p.width,
            p.height,
        )
    } else {
        (
            c.frame.run(
                if scene.coherent_samples {
                    if scene.float_compositing { 23. } else { 36. }
                } else {
                    0.
                },
                scene.extent,
                &planes,
                |_| {},
            )?,
            scene.width,
            scene.height,
        )
    };
    if !c.blur_fixes.is_empty() && scene.coherent_samples && scene.resolve.is_some() {
        c.resolve_blur_ties(output, &planes)?;
    }
    c.frame.release(&planes);
    if scene.presentation.is_some() {
        let crop = Rect::new(0, 0, width, height);
        if output.rect != crop {
            let clipped = c.copy(output, crop)?;
            c.frame.release(&[output]);
            output = clipped;
        }
    }
    let (width, height) = if let Some(p) = &scene.presentation {
        (p.width, p.height)
    } else {
        (width, height)
    };
    // Command version 8 carries the cropped scene's absolute output rect;
    // presenting at the origin would sample the top-left of the camera frame
    // instead of the requested region. Version 7 scenes have no output rect
    // and keep the origin-sized presentation surface.
    let presented = scene.output.unwrap_or(Rect::new(0, 0, width, height));
    let source = output;
    output = c.frame.run(
        if scene.presentation.is_some() {
            if scene.float_compositing && scene.color_management.is_none() {
                33.
            } else {
                18.
            }
        } else {
            0.
        },
        presented,
        &[source],
        |u| {
            if let Some(p) = &scene.presentation {
                u[36..39].copy_from_slice(&[p.offset_x as f32, p.offset_y as f32, p.scale as f32]);
            }
        },
    )?;
    c.frame.release(&[source]);
    Ok((output, width, height))
}
#[derive(Hash, PartialEq, Eq)]
struct ImageGridKey {
    node: String,
    fit: String,
    transform: Option<[u64; 6]>,
    paint_projection: Option<[u64; 9]>,
    width: u32,
    height: u32,
    sample: usize,
    level: u32,
    sketch_bitmap: bool,
    motion_axis: Option<u8>,
}
#[derive(Hash, PartialEq, Eq)]
struct GradientGridKey {
    node: String,
    kind: String,
    angle: u64,
    transform: Option<[u64; 6]>,
    paint_projection: Option<[u64; 9]>,
    offsets: Vec<u64>,
    sample: usize,
}
#[derive(Clone, Copy, Hash, PartialEq, Eq)]
enum BlurKernelKey {
    Box(u32),
    Tent(u64),
    SmallGaussian(u64),
    SketchGaussian(
        u32,
        u32,
        i32,
        usize,
        [u64; 2],
        Option<[u64; 6]>,
        Option<[u32; 2]>,
    ),
}
struct Compositor<'a, 'b, 'c> {
    frame: &'a mut Frame<'b>,
    scene: &'c GpuScene,
    masks: HashMap<MaskKey, Surface>,
    images: HashMap<Cow<'c, str>, Surface>,
    image_dims: HashMap<&'c str, [u32; 2]>,
    image_slots: HashMap<Cow<'c, str>, [i32; 2]>,
    mips: bool,
    blur_kernels: HashMap<BlurKernelKey, Surface>,
    certified_blur_kernels: HashMap<BlurKernelKey, Surface>,
    motion_kernels: HashMap<[u64; 6], Surface>,
    zoom_kernels: HashMap<[u64; 16], Surface>,
    image_grids: HashMap<ImageGridKey, (usize, Surface)>,
    gradient_grids: HashMap<GradientGridKey, Surface>,
    texture_math: Option<Surface>,
    texture_lookups: HashMap<String, Surface>,
    blur_fixes: Vec<futureox_design_kernel::fidelity::FalseHalfFix>,
    /// Tints inherited from Sketch groups/instances. They paint on each child
    /// before that child's effects so descendant shadows keep authored colour.
    inherited_tints: Vec<&'c GpuPaint>,
}
/// Atlas pages carry a zero border per slot: an out-of-bounds neighbour fetch
/// reads zero either way, so packed output is byte-identical to standalone
/// textures. Float pages stay at 1024² (16 MiB of RGBA32F) to fit the frame
/// surface budget alongside the scene.
const ATLAS_SIDE: u32 = 1024;
const ATLAS_MAX_IMAGE: u32 = 512;
const ATLAS_PAD: u32 = 1;
/// Shelf-pack the given float entries into stitched pages. Pages upload once
/// and every slot records its page origin for placed grid compilation.
fn pack_atlas_pages<'scene>(
    c: &mut Compositor<'_, '_, 'scene>,
    decoder: &mut Images,
    keys: &[(
        Cow<'scene, str>,
        Option<futureox_design_kernel::image_adjust::ImageAdjust>,
    )],
    linear: bool,
) -> Result<(), String> {
    let sources: Vec<(
        Cow<'scene, str>,
        Option<futureox_design_kernel::image_adjust::ImageAdjust>,
        std::sync::Arc<futureox_design_kernel::blend::Surface>,
    )> = keys
        .iter()
        .map(|(key, adjust)| {
            let (uri, level) = image_key_parts(key);
            Ok((
                key.clone(),
                *adjust,
                decoder.image_at_selected_level(uri, level)?,
            ))
        })
        .collect::<Result<_, String>>()?;
    struct Page<'scene> {
        buffer: Vec<f32>,
        x: u32,
        y: u32,
        row_height: u32,
        slots: HashMap<Cow<'scene, str>, [i32; 2]>,
    }
    let side = ATLAS_SIDE;
    let fits = |page: &Page<'_>, slot_w: u32, slot_h: u32| {
        (page.x + slot_w <= side && page.y + page.row_height.max(slot_h) <= side)
            || (page.y + page.row_height + slot_h <= side)
    };
    let mut pages = Vec::new();
    for (key, adjust, source) in &sources {
        let slot_w = source.rect.w + ATLAS_PAD * 2;
        let slot_h = source.rect.h + ATLAS_PAD * 2;
        let index = pages.iter().rposition(|p| fits(p, slot_w, slot_h));
        let page = match index {
            Some(i) => &mut pages[i],
            None => {
                pages.push(Page {
                    buffer: vec![0.; (side * side * 4) as usize],
                    x: 0,
                    y: 0,
                    row_height: 0,
                    slots: HashMap::new(),
                });
                pages.last_mut().expect("just pushed")
            }
        };
        if page.x + slot_w > side {
            page.y += page.row_height;
            page.x = 0;
            page.row_height = 0;
        }
        let origin = [(page.x + ATLAS_PAD) as i32, (page.y + ATLAS_PAD) as i32];
        let baked = adjust
            .filter(|a| !a.is_identity())
            .map(|a| adjusted_image_pixels(source, &a, linear));
        let pixels: &[Pixel] = baked.as_deref().unwrap_or(source.pixels.as_slice());
        for row in 0..source.rect.h {
            let dst = ((page.y + row + ATLAS_PAD) * side + page.x + ATLAS_PAD) as usize * 4;
            for column in 0..source.rect.w {
                let pixel = pixels[(row * source.rect.w + column) as usize].0;
                page.buffer[dst + (column as usize) * 4..dst + (column as usize) * 4 + 4]
                    .copy_from_slice(&pixel);
            }
        }
        page.x += slot_w;
        page.row_height = page.row_height.max(slot_h);
        page.slots.insert(key.clone(), origin);
    }
    for page in pages {
        let page_rect = Rect::new(0, 0, side, side);
        let surface = c.frame.upload_linear(page_rect, &page.buffer)?;
        for (key, origin) in page.slots {
            c.images.insert(key.clone(), surface);
            c.image_slots.insert(key, origin);
        }
    }
    Ok(())
}
/// Level-qualified texture key; level 0 with no adjustment keeps the plain URI
/// so existing lookups stay stable when mips and image adjustments are absent.
fn image_key<'a>(uri: &'a str, level: u32, adjust: Option<&str>) -> Cow<'a, str> {
    match (level, adjust) {
        (0, None) => Cow::Borrowed(uri),
        (_, None) => Cow::Owned(format!("{uri}#{level}")),
        (level, Some(adjust)) => Cow::Owned(format!("{uri}#{level}@{adjust}")),
    }
}
/// Inverse of `image_key` for the residency and atlas planners.
fn image_key_parts(key: &str) -> (&str, u32) {
    let Some((uri, tail)) = key.split_once('#') else {
        return (key, 0);
    };
    let (level, _) = tail.split_once('@').unwrap_or((tail, ""));
    (uri, level.parse().unwrap_or(0))
}
/// Stable cache tag for an authored image adjustment. Identity and absent both
/// share the unadjusted texture.
fn image_adjust_tag(
    adjust: Option<&futureox_design_kernel::image_adjust::ImageAdjust>,
) -> Option<String> {
    let adjust = adjust.filter(|a| !a.is_identity())?;
    serde_json::to_string(adjust).ok()
}
/// Bake image adjustments into the decoded, premultiplied storage domain.
/// `linear` selects the managed working-space core; encoded sRGB (including
/// Display P3 without colour management) uses the sRGB bookends, matching the
/// CPU sampler and the hosted texture bake.
fn adjusted_image_pixels(
    source: &futureox_design_kernel::blend::Surface,
    adjust: &futureox_design_kernel::image_adjust::ImageAdjust,
    linear: bool,
) -> Vec<Pixel> {
    // Both powers the pipeline takes are the same for every texel.
    let prepared = adjust.prepare();
    source
        .pixels
        .iter()
        .map(|pixel| {
            let alpha = pixel.0[3];
            if alpha <= 0. {
                return *pixel;
            }
            let straight = [pixel.0[0] / alpha, pixel.0[1] / alpha, pixel.0[2] / alpha];
            let straight = if linear {
                prepared.apply_linear(straight)
            } else {
                prepared.apply_srgb(straight)
            };
            Pixel([
                straight[0] * alpha,
                straight[1] * alpha,
                straight[2] * alpha,
                alpha,
            ])
        })
        .collect()
}
/// Selects the fourth texture-replay input for one capture tile. The shader
/// returns before sampling the measured clip-weight atlas when unclipped, so
/// those tiles bind the frame's transparent placeholder and the 4 MiB table is
/// built and uploaded only once a clipped tile needs it.
fn replay_clip_input(
    clipped: bool,
    placeholder: Surface,
    atlas: impl FnOnce() -> Result<Surface, String>,
) -> Result<Surface, String> {
    if clipped { atlas() } else { Ok(placeholder) }
}
impl<'c> Compositor<'_, '_, 'c> {
    fn paint_level(&self, n: &GpuNode, p: &GpuPaint, dims: [u32; 2]) -> u32 {
        if p.paint_projection.is_some() {
            return 0;
        }
        if n.sketch_layer_gaussian
            .as_ref()
            .is_some_and(SketchLayerGaussian::reads_bitmap)
        {
            return 0;
        }
        if !self.mips {
            return if p.sketch_bitmap_sampling {
                futureox_design_kernel::paint::sketch_bitmap_mip_level(
                    n.rect, n.matrix, n.size, dims, &p.paint,
                )
                .unwrap_or(0)
            } else {
                0
            };
        }
        let level = futureox_design_kernel::paint::image_mip_level(
            n.rect, n.matrix, n.size, dims, &p.paint,
        )
        .unwrap_or(0);
        level.min(futureox_design_kernel::image_mipmap::mip_levels(dims) - 1)
    }
    fn draw_scalar(
        &mut self,
        ids: &[String],
        mut target: Surface,
        clip: Option<Surface>,
        depth: usize,
    ) -> Result<Surface, String> {
        if depth > 64 {
            return Err("Native GPU scene nesting exceeds 64".into());
        }
        let scene = self.scene;
        for id in ids {
            let Some(n) = scene.nodes.get(id) else {
                continue;
            };
            if n.opacity <= 0. {
                continue;
            }
            if !scene.float_compositing
                && self.inherited_tints.is_empty()
                && n.children.is_empty()
                && n.effects.is_empty()
                && n.blend == "normal"
                && n.opacity == 1.
                && n.strokes.is_empty()
                && n.fills.len() == 1
                && n.fills[0].blend == "normal"
                && n.fills[0].stops.len() <= 32
            {
                let p = &n.fills[0];
                let mask = self.mask(&n.fill, 4)?;
                let image = if p.kind == "image" {
                    *self
                        .images
                        .get(p.image.as_deref().unwrap_or(""))
                        .ok_or("Missing image")?
                } else {
                    mask
                };
                let mut inputs = vec![mask, image];
                inputs.extend(clip);
                let mut u = parameters(target.rect, &inputs);
                self.configure_paint(&mut u, n, p, 4)?;
                u[16..20].copy_from_slice(&[16., 0., n.opacity as f32, f32::from(clip.is_some())]);
                self.frame.draw(target, u, &inputs, true, None)?;
                continue;
            }
            let (source, under_shadows) = self.scalar_node(n, target, depth)?;
            for (shadow, shadow_blend) in under_shadows.into_iter().rev() {
                let next_target = self.merge(shadow, target, &shadow_blend, n.opacity, clip)?;
                if next_target.id != target.id {
                    self.frame.release(&[target]);
                }
                self.frame.release(&[shadow]);
                target = next_target;
            }
            let next = if n.passthrough {
                self.interpolate(source, target, n.opacity, clip)?
            } else if n.rotated_backdrop_bounds.is_some() {
                let coverage = self.mask(&n.fill, 4)?;
                self.replace_backdrop(source, target, n, clip, coverage)?
            } else {
                self.merge(source, target, &n.blend, n.opacity, clip)?
            };
            if next.id != target.id {
                self.frame.release(&[target]);
            }
            self.frame.release(&[source]);
            target = next;
        }
        Ok(target)
    }
    fn scalar_node(
        &mut self,
        n: &'c GpuNode,
        backdrop: Surface,
        depth: usize,
    ) -> Result<(Surface, Vec<(Surface, String)>), String> {
        if depth > 64 {
            return Err("Native GPU scene nesting exceeds 64".into());
        }
        let scene = self.scene;
        let mut layer = if n.passthrough {
            self.copy(backdrop, n.rect)?
        } else {
            self.frame.empty(n.rect)?
        };
        let fill = self.mask(&n.fill, 4)?;
        let tint_depth = self.inherited_tints.len();
        let inherited_tints = self.inherited_tints.clone();
        let has_children = !n.children.is_empty();
        let own_tints: &'c [GpuPaint] = if !n.tints.is_empty() {
            &n.tints
        } else if let Some(tint) = &n.tint {
            std::slice::from_ref(tint)
        } else {
            &[]
        };
        if has_children {
            self.inherited_tints.extend(own_tints.iter());
        }
        if let Some(fx) = futureox_design_kernel::scene::selected_backdrop(&n.effects) {
            let sketch_backdrop = fx.sketch_backdrop
                || fx
                    .gradient_blur
                    .as_ref()
                    .is_some_and(|g| g.sketch.is_some());
            if let Some((bounds, ramp)) = n
                .rotated_backdrop_bounds
                .zip(fx.gradient_blur.as_ref().filter(|g| g.sketch.is_some()))
                .filter(|_| fx.radius > 0.)
            {
                let sigma = fx.sketch_backdrop_sigma(n.matrix.max_scale());
                let reach =
                    futureox_design_kernel::sketch_progressive_blur::read_reach(ramp, sigma);
                let capture =
                    futureox_design_kernel::sketch_progressive_blur::rotated_local_capture_rect(
                        n.matrix, n.inverse, n.size, n.rect, reach,
                    )
                    .ok_or("Invalid rotated Sketch backdrop capture")?;
                let [a, b, c, d, tx, ty] = n.matrix.0;
                let [sx, sy] = [a.hypot(b), c.hypot(d)];
                let copy = self.frame.run(26., capture, &[backdrop], |u| {
                    u[36..40].copy_from_slice(&bounds.map(|v| v as f32));
                    u[40..42].copy_from_slice(&[sx as f32, sy as f32]);
                    u[44..46].copy_from_slice(&[tx as f32, ty as f32]);
                    u[48..52].copy_from_slice(&[a as f32, b as f32, c as f32, d as f32]);
                    u[52..55].copy_from_slice(&[1., 1., 1.]);
                })?;
                let local_matrix =
                    futureox_design_kernel::math::Transform([sx, 0., 0., sy, 0., 0.]);
                let mixed = match self.sketch_blur_ramp_with_matrix(
                    copy,
                    n,
                    local_matrix,
                    fx,
                    sigma,
                    true,
                    [0., 0.],
                ) {
                    Ok(s) => s,
                    Err(e) => {
                        self.frame.release(&[copy]);
                        return Err(e);
                    }
                };
                if mixed.id != copy.id {
                    self.frame.release(&[copy]);
                }
                let blurred = match self.backdrop_color_controls(mixed, fx) {
                    Ok(s) => s,
                    Err(e) => {
                        self.frame.release(&[mixed]);
                        return Err(e);
                    }
                };
                if mixed.id != blurred.id {
                    self.frame.release(&[mixed]);
                }
                let [ia, ib, ic, id, itx, ity] = n.inverse.0;
                let (rx, ry) = (f64::from(n.rect.x), f64::from(n.rect.y));
                let itx_rel = (ia * rx + ic * ry + itx) as f32;
                let ity_rel = (ib * rx + id * ry + ity) as f32;
                let next = match self.frame.run(26., n.rect, &[blurred, fill], |u| {
                    u[36..40].copy_from_slice(&bounds.map(|v| v as f32));
                    u[40..43].copy_from_slice(&[ia as f32, ic as f32, itx_rel]);
                    u[44..47].copy_from_slice(&[ib as f32, id as f32, ity_rel]);
                    u[48..50].copy_from_slice(&[sx as f32, sy as f32]);
                    u[52..56].copy_from_slice(&[1., 1., 2., 1.]);
                }) {
                    Ok(s) => s,
                    Err(e) => {
                        self.frame.release(&[blurred]);
                        return Err(e);
                    }
                };
                self.frame.release(&[blurred, layer]);
                layer = next;
            } else {
                let frost = n
                    .glass_shape
                    .as_ref()
                    .and_then(|_| fx.sketch_frost_aperture(n.matrix, n.backdrop_box));
                let mixed = if let Some(aperture) = frost {
                    let copy = self.copy(backdrop, aperture)?;
                    self.backdrop_blur(copy, n, fx, false, n.backdrop_box)?
                } else if sketch_backdrop {
                    let [x, y, w, h] = n.backdrop_box;
                    let capture = Rect::new(x as i32, y as i32, w as u32, h as u32);
                    let copy = self.frame.acquire(capture)?;
                    let mut u = parameters(capture, &[backdrop]);
                    u[0] = x as f32;
                    u[1] = y as f32;
                    if n.rotated_backdrop_bounds.is_some() {
                        u[16] = 26.;
                        Self::backdrop_capture_uniforms(n, true, &mut u);
                    }
                    self.frame.draw(copy, u, &[backdrop], false, None)?;
                    self.backdrop_blur(copy, n, fx, true, n.backdrop_box)?
                } else if fx.kind == "background-blur"
                    && fx
                        .gradient_blur
                        .as_ref()
                        .is_some_and(|gradient| gradient.sketch.is_none())
                {
                    let copy = self.copy(backdrop, n.rect)?;
                    self.backdrop_blur(copy, n, fx, false, n.backdrop_box)?
                } else {
                    let copy = self.copy(backdrop, n.rect)?;
                    let raw =
                        self.blur(copy, fx.backdrop_radius() * n.matrix.max_scale(), false)?;
                    let mixed = self.gradient_blur(copy, raw, n, fx)?;
                    if mixed.id != raw.id && raw.id != copy.id {
                        self.frame.release(&[raw]);
                    }
                    if mixed.id != copy.id {
                        self.frame.release(&[copy]);
                    }
                    mixed
                };
                let blurred = self.backdrop_color_controls(mixed, fx)?;
                if mixed.id != blurred.id {
                    self.frame.release(&[mixed]);
                }
                let next = if fx.kind == "glass" {
                    self.glass(blurred, fill, n, fx, false, None)?
                } else {
                    self.compose(blurred, layer, "normal", 1., Some(fill))?
                };
                self.frame.release(&[blurred, layer]);
                layer = next;
            }
        }
        for p in &n.fills {
            if !p.visible {
                continue;
            }
            let painted = self.paint(n, p, fill, 4)?;
            layer = self.merge(painted, layer, &p.blend, 1., None)?;
            self.frame.release(&[painted]);
        }
        if has_children && !inherited_tints.is_empty() {
            let next = self.apply_tint_list(layer, inherited_tints.iter().copied())?;
            if next.id != layer.id {
                self.frame.release(&[layer]);
            }
            layer = next;
        }
        let clip = n.clip.then_some(fill);
        let mask_id = n.mask_id.as_ref();
        let mut mask_surface = None;
        if let Some(id) = mask_id {
            let empty = self.frame.empty(n.rect)?;
            let masked = if let Some(mask_node) = scene.nodes.get(id) {
                let (raw, extra) = self.scalar_node(mask_node, empty, depth + 1)?;
                let mut target = empty;
                for (shadow, blend_mode) in extra {
                    let next =
                        self.compose(shadow, target, &blend_mode, mask_node.opacity, None)?;
                    self.frame.release(&[shadow, target]);
                    target = next;
                }
                let masked = self.compose(raw, target, "normal", mask_node.opacity, None)?;
                self.frame.release(&[raw, target]);
                masked
            } else {
                empty
            };
            let masked = if scene
                .nodes
                .get(id)
                .is_some_and(|n| n.mask_type.as_deref() == Some("luminance"))
            {
                let next = self.frame.run(30., masked.rect, &[masked], |_| {})?;
                self.frame.release(&[masked]);
                next
            } else {
                masked
            };
            mask_surface = Some(masked);
        }
        if mask_surface.is_some() {
            let children: Vec<_> = n
                .children
                .iter()
                .filter(|id| Some(*id) != mask_id)
                .cloned()
                .collect();
            let copy = if n.passthrough {
                self.copy(layer, layer.rect)?
            } else {
                self.frame.empty(layer.rect)?
            };
            let content = self.draw_scalar(&children, copy, clip, depth + 1)?;
            let combined = if n.passthrough {
                self.interpolate(content, layer, 1., mask_surface)?
            } else {
                self.compose(content, layer, "normal", 1., mask_surface)?
            };
            self.frame.release(&[content]);
            if combined.id != layer.id {
                self.frame.release(&[layer]);
            }
            layer = combined;
        } else {
            layer = self.draw_scalar(&n.children, layer, clip, depth + 1)?;
        }
        if let Some(clip) = clip
            && clip.id != fill.id
            && mask_surface.is_none_or(|m| m.id != clip.id)
        {
            self.frame.release(&[clip]);
        }
        if let Some(mask) = mask_surface {
            self.frame.release(&[mask]);
        }
        for s in &n.strokes {
            let raw = self.mask(&s.path, 4)?;
            let mask = if s.align != "center" {
                self.combine(raw, fill, n.rect, s.align == "outside")?
            } else {
                raw
            };
            let painted = self.paint(n, &s.paint, mask, 4)?;
            layer = self.merge(painted, layer, &s.paint.blend, 1., None)?;
            self.frame.release(&[painted]);
            if mask.id != raw.id {
                self.frame.release(&[mask]);
            }
        }
        if !has_children {
            layer = self.apply_tint_list(layer, inherited_tints.iter().copied())?;
            layer = self.apply_tint_list(layer, own_tints)?;
        }
        self.inherited_tints.truncate(tint_depth);
        let sc = n.matrix.max_scale();
        let separate_outer_shadows =
            n.separate_outer_shadows || has_blended_outer_shadow(n.mask, &n.effects);
        let mut under_shadows: Vec<(Surface, String)> = Vec::new();
        let shares_shadow_basis = separate_outer_shadows
            || n.effects
                .iter()
                .filter(|fx| fx.visible && matches!(fx.kind.as_str(), "shadow" | "inner-shadow"))
                .take(2)
                .count()
                == 2;
        let mut shadow_basis = None;
        // A layer filter replaces the shape a later shadow could knock out.
        // The CPU keeps its authored fill contour as the geometric knockout
        // source in that case only.
        let mut silhouette_blurred = false;
        for fx in &n.effects {
            if !fx.visible || matches!(fx.kind.as_str(), "background-blur" | "glass") {
                continue;
            }
            let shadow_effect = matches!(fx.kind.as_str(), "shadow" | "inner-shadow");
            if shadow_effect {
                if shares_shadow_basis {
                    shadow_basis.get_or_insert(layer);
                }
            } else if let Some(basis) = shadow_basis.take() {
                self.release_except([basis], &[layer]);
            }
            if fx.kind == "texture" && fx.texture_amount() == 0. {
                continue;
            }
            if fx.kind == "color-controls" {
                let next = self.color_controls(layer, fx.color_controls.as_ref())?;
                if next.id != layer.id {
                    self.frame.release(&[layer]);
                }
                layer = next;
            } else if matches!(
                fx.kind.as_str(),
                "gaussian-blur" | "motion-blur" | "zoom-blur"
            ) {
                silhouette_blurred = true;
                let next = self.spatial_blur(layer, n, fx, false)?;
                if next.id != layer.id {
                    self.frame.release(&[layer]);
                }
                layer = next;
            } else if fx.kind == "blur" {
                if fx.blur_radius() > 0. || fx.gradient_blur.is_some() {
                    silhouette_blurred = true;
                }
                let next = if fx.gradient_blur.is_some() {
                    self.progressive_layer_blur(layer, n, fx, sc)?
                } else {
                    self.blur(layer, fx.blur_radius() * sc, false)?
                };
                if next.id != layer.id {
                    self.frame.release(&[layer]);
                }
                layer = next;
            } else if shadow_effect {
                let inner = fx.kind == "inner-shadow";
                let basis = shadow_basis.unwrap_or(layer);
                let spread_key =
                    futureox_design_kernel::sketch_shadow_optics::spread_path_key(&n.id, fx);
                let spread_path = self.scene.shadow_spread_paths.get(&spread_key);
                // `showShadowBehindNode: false` knocks the shadow out with the
                // authored fill geometry, not the rendered layer alpha. That
                // keeps clipped frames, translucent fills and stroked shapes
                // at the CPU's full-strength outer shadow.
                let geometric = geometric_shadow(n, fx, inner, silhouette_blurred);
                let fill_mask = if geometric {
                    Some(self.mask(&n.fill, 4)?)
                } else {
                    None
                };
                let cast = if let Some(mask) = fill_mask {
                    if mask.rect == n.rect {
                        mask
                    } else {
                        self.copy(mask, n.rect)?
                    }
                } else {
                    basis
                };
                let blurred = self.filtered_shadow_alpha(cast, n, fx, spread_path, sc)?;
                let color = rgb(self.scene, &fx.color)?;
                let shape = if inner || fx.shadow_knockout {
                    basis
                } else {
                    layer
                };
                let offset = effect_paint_offset(n.matrix, fx);
                let mut shadow_inputs = vec![shape, blurred];
                if let Some(mask) = fill_mask {
                    shadow_inputs.push(mask);
                }
                let shadow = self.frame.run(6., n.rect, &shadow_inputs, |u| {
                    u[28..32].copy_from_slice(&[0., color[0], color[1], color[2]]);
                    u[32] =
                        fx.opacity as f32 * self.scene.colors.get(&fx.color).map_or(1., |c| c[3]);
                    if geometric {
                        // Knock out with max(fill_mask, basis.a) over (1 - basis.a).
                        u[42] = 1.;
                    } else if fx.shadow_knockout {
                        u[41] = 1. / n.shadow_paint_alpha.unwrap_or(1.);
                    }
                    u[36..40].copy_from_slice(&[
                        1.,
                        offset.x as f32,
                        offset.y as f32,
                        f32::from(inner),
                    ]);
                })?;
                if let Some(mask) = fill_mask {
                    self.release_except([cast, blurred], &[layer, basis, mask]);
                } else {
                    self.release_except([blurred], &[layer, basis]);
                }
                if inner {
                    let next = self.compose(shadow, layer, fx.effective_blend(), 1., None)?;
                    self.release_except([layer, shadow], shadow_basis.as_slice());
                    layer = next;
                } else if separate_outer_shadows {
                    under_shadows.push((shadow, fx.effective_blend().to_owned()));
                } else {
                    let next = self.compose(layer, shadow, "normal", 1., None)?;
                    self.release_except([layer, shadow], shadow_basis.as_slice());
                    layer = next;
                }
            } else if fx.kind == "noise" || fx.kind == "texture" {
                let texture_blend = if fx.kind == "texture" {
                    blend(fx.effective_blend())?
                } else {
                    0.
                };
                let mut inputs = vec![layer];
                if let Some(field) = self.texture_parameters(n, fx)? {
                    inputs.push(field);
                }
                let mut noise_u = [0_f32; 256];
                if fx.kind == "noise" {
                    configure_noise_uniforms(self.scene, fx, &mut noise_u)?;
                }
                let next = self.frame.run(
                    if fx.kind == "noise" { 7. } else { 8. },
                    n.rect,
                    &inputs,
                    |u| {
                        for i in 0..4 {
                            u[20 + i] = n.inverse.0[i] as f32;
                            u[180 + i] = n.matrix.0[i] as f32;
                        }
                        u[24..28].copy_from_slice(&[
                            n.inverse.0[4] as f32,
                            n.inverse.0[5] as f32,
                            n.size[0] as f32,
                            n.size[1] as f32,
                        ]);
                        if fx.kind == "noise" && fx.noise.is_some() {
                            u[28..40].copy_from_slice(&noise_u[28..40]);
                            u[44..48].copy_from_slice(&noise_u[44..48]);
                        } else if fx.kind == "texture" {
                            u[46] = texture_blend;
                        }
                        u[42] = f32::from(fx.texture.is_some());
                        u[43] = f32::from(fx.texture.as_ref().is_some_and(|t| t.clip_to_shape));
                        u[40..42].copy_from_slice(&[
                            if fx.kind == "noise" {
                                fx.amount as f32
                            } else {
                                (fx.amount * fx.opacity * 2.) as f32
                            },
                            fx.opacity as f32,
                        ]);
                    },
                )?;
                self.frame.release(&[layer]);
                layer = next;
            }
        }
        if let Some(basis) = shadow_basis {
            self.release_except([basis], &[layer]);
        }
        Ok((layer, under_shadows))
    }
    // Validate only tiles with pending ties after all clips and siblings.
    // Expected samples and replacements are opaque, so premultiplied and
    // straight bytes agree on every candidate that passes the exact check.
    fn resolve_blur_ties(&mut self, output: Surface, planes: &[Surface]) -> Result<(), String> {
        use futureox_design_kernel::fidelity::apply_false_half_fixes;
        const TILE: i32 = 128;
        let mut fixes = std::mem::take(&mut self.blur_fixes);
        let tile_key = |x: i32, y: i32| (x.div_euclid(2 * TILE), y.div_euclid(2 * TILE));
        fixes.sort_by_key(|fix| tile_key(fix.x, fix.y));
        for group in fixes.chunk_by(|a, b| tile_key(a.x, a.y) == tile_key(b.x, b.y)) {
            let (x, y) = tile_key(group[0].x, group[0].y);
            let tile =
                Rect::new(x * TILE, y * TILE, TILE as u32, TILE as u32).intersect(output.rect);
            if tile.empty() {
                continue;
            }
            let source = Rect::new(2 * tile.x, 2 * tile.y, 2 * tile.w, 2 * tile.h);
            let mut samples = Vec::with_capacity(4);
            for plane in planes {
                let bytes = self.frame.read_surface_rect(*plane, source)?;
                if bytes.len() != source.pixels() * 4 {
                    return Err("Incomplete native layer-blur sample region".into());
                }
                samples.push(bytes);
            }
            if samples.len() != 4 {
                return Err("Expected four native layer-blur sample planes".into());
            }
            let mut bytes = self.frame.read_surface_rect(output, tile)?;
            apply_false_half_fixes(
                &mut bytes,
                [&samples[0], &samples[1], &samples[2], &samples[3]],
                tile.w,
                tile.h,
                source.x,
                source.y,
                group,
            );
            let patch = self.frame.upload(tile, &bytes)?;
            let u = parameters(output.rect, &[patch]);
            self.frame
                .draw_region(output, u, &[patch], false, None, Some(tile))?;
            self.frame.release(&[patch]);
        }
        Ok(())
    }
    // The device export contract has byte tie corrections and a folded
    // dither that the ordinary display tent does not implement. As for
    // gradient blur, bridge only the resolved layer, in absolute coordinates.
    fn device_layer_blur(
        &mut self,
        input: Surface,
        plan: futureox_design_kernel::effects::DeviceLayerBlur,
        radius: f64,
    ) -> Result<Surface, String> {
        if radius <= 0. {
            return Ok(input);
        }
        if !radius.is_finite() || radius > 512. {
            return Err("Native blur radius exceeds 512 pixels".into());
        }
        let mut source = futureox_design_kernel::blend::Surface::new(input.rect)?;
        let mut bytes = self.frame.read_surface_rect(input, input.rect)?;
        if bytes.len() != source.pixels.len() * 4 {
            return Err("Expected a byte layer for device export blur".into());
        }
        for (pixel, rgba) in source.pixels.iter_mut().zip(bytes.chunks_exact(4)) {
            pixel.0 = std::array::from_fn(|i| f32::from(rgba[i]) / 255.);
        }
        let filtered = plan.apply(source, radius, &mut self.blur_fixes)?;
        for (rgba, pixel) in bytes.chunks_exact_mut(4).zip(filtered.pixels.iter()) {
            // Keep premultiplied byte samples until final composition.
            rgba.copy_from_slice(
                &pixel
                    .0
                    .map(|v| (v.clamp(0., 1.) * 255.).round_ties_even() as u8),
            );
        }
        self.frame.upload(input.rect, &bytes)
    }
    fn gradient_blur(
        &mut self,
        sharp: Surface,
        blurred: Surface,
        n: &GpuNode,
        fx: &Effect,
    ) -> Result<Surface, String> {
        self.gradient_blur_at(sharp, blurred, n, fx, [0., 0.])
    }
    fn gradient_blur_at(
        &mut self,
        sharp: Surface,
        blurred: Surface,
        n: &GpuNode,
        fx: &Effect,
        origin: [f64; 2],
    ) -> Result<Surface, String> {
        let Some(params) = &fx.gradient_blur else {
            return Ok(blurred);
        };
        let a = self.frame.read_surface(sharp)?;
        let b = self.frame.read_surface(blurred)?;
        let mut target = futureox_design_kernel::blend::Surface::new(sharp.rect)?;
        let mut full = futureox_design_kernel::blend::Surface::new(blurred.rect)?;
        for (p, v) in target.pixels.iter_mut().zip(a.chunks_exact(4)) {
            p.0.copy_from_slice(v);
        }
        for (p, v) in full.pixels.iter_mut().zip(b.chunks_exact(4)) {
            p.0.copy_from_slice(v);
        }
        // Cropped backdrop textures store texel 0 at the fractional box origin,
        // while the integer rect may truncate that origin. The CPU composite
        // adds the same offset before projecting into node space.
        futureox_design_kernel::effects::gradient_blur_composite_at(
            &mut target,
            &full,
            &n.matrix.inverse_composed(sharp.rect)?,
            params,
            futureox_design_kernel::math::Point::new(origin[0], origin[1]),
        );
        if !self.scene.float_compositing {
            target.quantize_rgba8();
        }
        self.frame.upload_parameters(
            sharp.rect,
            &target
                .pixels
                .into_iter()
                .flat_map(|p| p.0)
                .collect::<Vec<_>>(),
        )
    }
    fn glass(
        &mut self,
        background: Surface,
        geometry: Surface,
        n: &GpuNode,
        fx: &Effect,
        unmasked: bool,
        sample: Option<usize>,
    ) -> Result<Surface, String> {
        let resolved_glass = fx.evaluated_glass();
        let tint = glass_tint(self.scene, fx)?;
        if let Some((shape, glass)) = n.glass_shape.zip(resolved_glass.as_ref()) {
            let values = futureox_design_kernel::optics::field_with_raster(
                n.rect,
                shape,
                n.matrix,
                glass,
                sample,
                self.scene.software_raster,
            )?;
            let field = self.frame.upload_parameters(n.rect, &values)?;
            if let Some((replay, sample)) = n.capture_replay.as_ref().zip(sample) {
                let output = self.frame.empty(n.rect)?;
                for (origin, region) in replay.tiles(n.rect) {
                    let plan = replay.tile(origin, sample)?;
                    let source = self.capture_background(&plan)?;
                    let mut u = parameters(n.rect, &[source, field, geometry]);
                    u[16] = 34.;
                    u[39] = f32::from(unmasked);
                    u[40] = glass.chromatic_aberration();
                    u[46] = 3.;
                    u[47] = 8.;
                    u[60..64].copy_from_slice(&tint);
                    u[48..52].copy_from_slice(&[
                        1.,
                        origin[0] as f32,
                        origin[1] as f32,
                        plan.density,
                    ]);
                    self.frame.draw_region(
                        output,
                        u,
                        &[source, field, geometry],
                        false,
                        None,
                        Some(region),
                    )?;
                    self.frame.release(&[source]);
                }
                self.frame.release(&[field]);
                return Ok(output);
            }
            let offset = futureox_design_kernel::optics::sample_offset(sample)?;
            let next = self
                .frame
                .run(34., n.rect, &[background, field, geometry], |u| {
                    u[39] = f32::from(unmasked);
                    u[40] = glass.chromatic_aberration();
                    u[44..46].copy_from_slice(&offset);
                    u[46] = 3.;
                    u[47] = 8.;
                    u[60..64].copy_from_slice(&tint);
                })?;
            self.frame.release(&[field]);
            return Ok(next);
        }
        let mut field = self.frame.run(9., n.rect, &[geometry], |_| {})?;
        let mut step = n.rect.w.max(n.rect.h).next_power_of_two() / 2;
        while step >= 1 {
            let next = self
                .frame
                .run(10., n.rect, &[field], |u| u[36] = step as f32)?;
            self.frame.release(&[field]);
            field = next;
            step /= 2;
        }
        let scale = n.matrix.max_scale();
        let center = n.matrix.point(Point::new(n.size[0] * 0.5, n.size[1] * 0.5));
        let next = self
            .frame
            .run(11., n.rect, &[background, field, geometry], |u| {
                u[36..40].copy_from_slice(&[
                    (fx.radius * scale * 2.).max(4.) as f32,
                    (fx.amount * scale) as f32,
                    fx.opacity as f32,
                    f32::from(unmasked),
                ]);
                if fx.evaluated_glass().is_some() {
                    let values = futureox_design_kernel::material::GlassMaterial::new(fx, scale)
                        .with_center([center.x, center.y])
                        .uniforms();
                    u[36..39].copy_from_slice(&values[..3]);
                    u[40..49].copy_from_slice(&values[4..13]);
                }
                u[60..64].copy_from_slice(&tint);
            })?;
        self.frame.release(&[field]);
        Ok(next)
    }
    fn capture_background(
        &mut self,
        plan: &futureox_design_kernel::glass_capture::TilePlan,
    ) -> Result<Surface, String> {
        let rect = Rect::new(0, 0, plan.side, plan.side);
        let filter = plan.filter_plan()?;
        let source = self.frame.empty(rect)?;
        for primitive in &plan.primitives {
            let mut u = parameters(rect, &[]);
            u[16] = 12.;
            u[48..52].copy_from_slice(&primitive.color);
            self.frame
                .draw_region(source, u, &[], false, None, Some(primitive.rect))?;
        }
        let mut filtered = self.frame.empty(rect)?;
        if !filter.down_rect.empty() {
            let mut u = parameters(rect, &[source]);
            u[16] = 40.;
            u[36..38].copy_from_slice(&filter.origin);
            u[38..40].copy_from_slice(&filter.gradient);
            u[40..42].copy_from_slice(&filter.source_origin);
            self.frame
                .draw_region(filtered, u, &[source], false, None, Some(filter.down_rect))?;
        }
        self.frame.release(&[source]);
        for axis in 0..2 {
            let next = self.frame.empty(rect)?;
            if !filter.blur_rect.empty() {
                let mut u = parameters(rect, &[filtered]);
                u[16] = 41.;
                u[36..39].copy_from_slice(&[plan.kernel_count, axis as f32, 64.]);
                self.frame.draw_region(
                    next,
                    u,
                    &[filtered],
                    false,
                    None,
                    Some(filter.blur_rect),
                )?;
            }
            self.frame.release(&[filtered]);
            filtered = next;
        }
        Ok(filtered)
    }
    fn texture_clip_atlas(&mut self) -> Result<Surface, String> {
        if let Some(texture) = self.texture_math {
            return Ok(texture);
        }
        use futureox_design_kernel::texture_noise::clip_weight;
        let mut bytes = Vec::new();
        bytes
            .try_reserve_exact(1024 * 1024 * 4)
            .map_err(|_| "Could not allocate texture clip math atlas")?;
        bytes.resize(1024 * 1024 * 4, 0);
        bytes[..clip_weight::BASELINE_BYTES].copy_from_slice(clip_weight::baseline_root_bytes());
        bytes[clip_weight::BASELINE_BYTES..clip_weight::TOTAL_BYTES]
            .copy_from_slice(clip_weight::residual_bytes());
        let texture = self.frame.upload(Rect::new(0, 0, 1024, 1024), &bytes)?;
        self.texture_math = Some(texture);
        Ok(texture)
    }
    fn texture_source(
        &mut self,
        plan: &SourcePlan,
        template: &futureox_design_kernel::blend::Surface,
    ) -> Result<Surface, String> {
        let rect = Rect::new(0, 0, plan.side, plan.side);
        let source = self.frame.empty(rect)?;
        if plan.paint.kind == "solid" {
            let color = Pixel::hex(&plan.paint.color, 1.)?.0;
            let mut u = parameters(rect, &[]);
            u[16] = 12.;
            u[48..52].copy_from_slice(&color);
            self.frame
                .draw_region(source, u, &[], false, None, Some(plan.coverage))?;
            return Ok(source);
        }
        if plan.paint.kind != "linear" {
            return Err("Unsupported texture replay source paint".into());
        }
        let key = serde_json::to_string(&plan.paint).map_err(|e| e.to_string())?;
        let lookup = if let Some(lookup) = self.texture_lookups.get(&key) {
            *lookup
        } else {
            let gradient = futureox_design_kernel::figma_gradient::from_paint(&plan.paint)?;
            let lookup = self
                .frame
                .upload(Rect::new(0, 0, 1024, 2), gradient.lookup_bytes())?;
            self.texture_lookups.insert(key, lookup);
            lookup
        };
        let field = {
            let grid = plan.sampling_grid(template)?;
            self.frame
                .upload_replay_parameters(grid.rect, &grid.values)?
        };
        let mut u = parameters(rect, &[lookup, field]);
        u[16] = 45.;
        u[32] = plan.paint.opacity as f32;
        self.frame.draw_region(
            source,
            u,
            &[lookup, field],
            false,
            None,
            Some(plan.coverage),
        )?;
        Ok(source)
    }
    fn texture_tile(
        &mut self,
        plan: &TextureTilePlan,
        target: Surface,
        clip: Option<Surface>,
        template: &futureox_design_kernel::blend::Surface,
    ) -> Result<(), String> {
        let expanded = self.texture_source(&plan.expanded, template)?;
        let original = plan
            .original
            .as_ref()
            .map(|source| self.texture_source(source, template))
            .transpose()?;
        let field = {
            let grid = plan.effect_sampling_grid(template)?;
            self.frame
                .upload_replay_parameters(grid.rect, &grid.values)?
        };
        let placeholder = self.frame.blank_planes()[0];
        let math = replay_clip_input(plan.capture.clipped, placeholder, || {
            self.texture_clip_atlas()
        })?;
        let side = plan.capture.capture_pixels;
        let effect = self.frame.empty(Rect::new(0, 0, side, side))?;
        let inputs = [expanded, original.unwrap_or(expanded), field, math];
        let mut u = parameters(effect.rect, &inputs);
        u[16] = 43.;
        u[36..40].copy_from_slice(&[
            plan.capture.scale,
            f32::from(plan.capture.clipped),
            f32::from(original.is_some()),
            side as f32,
        ]);
        u[40..46].copy_from_slice(&plan.capture.node_to_tile);
        self.frame
            .draw_region(effect, u, &inputs, false, None, Some(field.rect))?;
        self.frame.release(&[expanded]);
        if let Some(original) = original {
            self.frame.release(&[original]);
        }
        let coordinates = {
            let grid = plan.copyback_sampling_grid(template)?;
            self.frame
                .upload_replay_parameters(grid.rect, &grid.values)?
        };
        let mut inputs = vec![effect, coordinates];
        inputs.extend(clip);
        let mut u = parameters(target.rect, &inputs);
        u[16] = 44.;
        u[19] = f32::from(clip.is_some());
        let region = clip.map_or(plan.copyback_region, |clip| {
            plan.copyback_region.intersect(clip.rect)
        });
        // No leaf mask or intermediate byte layer: the source owns its shape
        // coverage, and the parent performs the only copyback UNORM8 store.
        if !region.empty() {
            self.frame
                .draw_region(target, u, &inputs, true, None, Some(region))?;
        }
        self.frame.release(&[effect]);
        Ok(())
    }
    fn replay_texture(
        &mut self,
        node: &GpuNode,
        targets: &mut [Surface],
        clip: Option<&[Surface]>,
    ) -> Result<bool, String> {
        let Some(replay) = &node.texture_replay else {
            return Ok(false);
        };
        if self.scene.float_compositing || targets.len() != 4 {
            return Err("Texture replay requires four SDR sample planes".into());
        }
        let mut captured = false;
        let mut passthrough = false;
        let mut unsupported = false;
        // Inspect outcomes before painting. Retain only origins, not a clone
        // of every authored paint and plan for a potentially large viewport.
        let mut origins = Vec::with_capacity(4);
        for (sample, target) in targets.iter().enumerate() {
            let tiles = replay.tiles(target.rect)?;
            for (origin, _) in &tiles {
                match replay.tile(*origin, sample, target.rect)? {
                    TileOutcome::Capture(_) => captured = true,
                    TileOutcome::Passthrough => passthrough = true,
                    TileOutcome::Empty => {}
                    TileOutcome::Unsupported => unsupported = true,
                }
            }
            origins.push(tiles);
        }
        if unsupported {
            return Ok(false);
        }
        if captured && passthrough {
            return Err("Mixed texture capture and passthrough tiles".into());
        }
        if passthrough {
            for sample in 0..4 {
                let mask = self.mask(&node.fill, sample)?;
                let combined = clip
                    .map(|clip| self.combine(mask, clip[sample], node.rect, false))
                    .transpose()?;
                for paint in &node.fills {
                    if paint.visible {
                        targets[sample] = self.paint_over(
                            node,
                            paint,
                            combined.unwrap_or(mask),
                            targets[sample],
                            sample,
                        )?;
                    }
                }
                if let Some(combined) = combined {
                    self.frame.release(&[combined]);
                }
            }
            return Ok(true);
        }
        let template = futureox_design_kernel::texture_replay::parameter_template()?;
        for (sample, tiles) in origins.into_iter().enumerate() {
            for (origin, _) in tiles {
                match replay.tile(origin, sample, targets[sample].rect)? {
                    TileOutcome::Capture(plan) => self.texture_tile(
                        &plan,
                        targets[sample],
                        clip.map(|clip| clip[sample]),
                        &template,
                    )?,
                    TileOutcome::Empty => {}
                    _ => return Err("Texture replay plan changed before drawing".into()),
                }
            }
        }
        Ok(true)
    }
    fn copy(&mut self, s: Surface, r: Rect) -> Result<Surface, String> {
        self.frame.run(0., r, &[s], |_| {})
    }
    fn mask(&mut self, p: &GpuPath, sample: usize) -> Result<Surface, String> {
        if let Some(area) = &p.area {
            let key = MaskKey::area(sample, area.first, area.count, p.rect);
            if let Some(s) = self.masks.get(&key) {
                return Ok(*s);
            }
            let out = if p.count == 0 {
                self.frame.empty(p.rect)?
            } else {
                self.frame.run(31., p.rect, &[], |u| {
                    u[36] = area.first as f32;
                    u[38] = if sample < 4 { sample as f32 + 1. } else { 0. };
                })?
            };
            self.masks.insert(key, out);
            return Ok(out);
        }
        let a = p
            .analytic
            .as_ref()
            .ok_or("Native coverage requires analytic path commands")?;
        let key = MaskKey::analytic(sample, a.first, a.count, p.rule == "evenodd", p.rect);
        if let Some(s) = self.masks.get(&key) {
            return Ok(*s);
        }
        let s = if p.count == 0 {
            self.frame.empty(p.rect)?
        } else {
            self.frame.run(20., p.rect, &[], |u| {
                u[36..40].copy_from_slice(&[
                    a.first as f32,
                    a.count as f32,
                    f32::from(p.rule == "evenodd"),
                    if sample < 4 { sample as f32 + 1. } else { 0. },
                ]);
                if let Some(b) = a.bands {
                    u[40..42].copy_from_slice(&[b as f32, p.rect.h.div_ceil(16) as f32]);
                }
            })?
        };
        self.masks.insert(key, s);
        Ok(s)
    }
    fn spread_alpha_surface(
        &mut self,
        p: &GpuPath,
        target_rect: Rect,
        sample: usize,
    ) -> Result<Surface, String> {
        if p.count == 0 || target_rect.empty() {
            return self.frame.empty(target_rect);
        }
        let raw = if let Some(area) = &p.area {
            self.frame.run(31., p.rect, &[], |u| {
                u[36] = area.first as f32;
                u[38] = if sample < 4 { sample as f32 + 1. } else { 0. };
            })?
        } else {
            let a = p
                .analytic
                .as_ref()
                .ok_or("Native coverage requires analytic path commands")?;
            self.frame.run(20., p.rect, &[], |u| {
                u[36..40].copy_from_slice(&[
                    a.first as f32,
                    a.count as f32,
                    f32::from(p.rule == "evenodd"),
                    if sample < 4 { sample as f32 + 1. } else { 0. },
                ]);
                if let Some(b) = a.bands {
                    u[40..42].copy_from_slice(&[b as f32, p.rect.h.div_ceil(16) as f32]);
                }
            })?
        };
        if raw.rect == target_rect {
            return Ok(raw);
        }
        let expanded = self.frame.run(0., target_rect, &[raw], |_| {});
        self.frame.release(&[raw]);
        expanded
    }
    fn combine(
        &mut self,
        a: Surface,
        b: Surface,
        r: Rect,
        outside: bool,
    ) -> Result<Surface, String> {
        self.frame
            .run(1., r, &[a, b], |u| u[36] = f32::from(outside))
    }
    fn replace_backdrop(
        &mut self,
        src: Surface,
        dst: Surface,
        n: &GpuNode,
        clip: Option<Surface>,
        coverage: Surface,
    ) -> Result<Surface, String> {
        let b = blend(&n.blend)?;
        self.frame.run(
            25.,
            dst.rect,
            &[src, dst, clip.unwrap_or(coverage), coverage],
            |u| {
                u[16..20].copy_from_slice(&[25., b, n.opacity as f32, f32::from(clip.is_some())]);
                if let Some(base) = n.sketch_backdrop_base {
                    u[36..40].copy_from_slice(&base);
                }
                u[40] = 1.;
                u[188..192].copy_from_slice(&[
                    coverage.rect.x as f32,
                    coverage.rect.y as f32,
                    coverage.rect.w as f32,
                    coverage.rect.h as f32,
                ]);
            },
        )
    }
    fn backdrop_capture_uniforms(n: &GpuNode, scalar: bool, u: &mut [f32; 256]) {
        let Some(bounds) = n.rotated_backdrop_bounds else {
            return;
        };
        let [a, b, c, d, tx, ty] = n.inverse.0.map(|v| v as f32);
        u[36..40].copy_from_slice(&bounds.map(|v| v as f32));
        u[40..43].copy_from_slice(&[a, c, tx]);
        u[44..47].copy_from_slice(&[b, d, ty]);
        for (out, value) in u[48..52].iter_mut().zip(n.matrix.0) {
            *out = value as f32;
        }
        u[52..54].copy_from_slice(&[1., f32::from(scalar)]);
    }

    fn compose(
        &mut self,
        src: Surface,
        dst: Surface,
        mode: &str,
        opacity: f64,
        mask: Option<Surface>,
    ) -> Result<Surface, String> {
        let b = blend(mode)?;
        let mut inputs = vec![src, dst];
        inputs.extend(mask);
        self.frame.run(3., dst.rect, &inputs, |u| {
            u[17] = b;
            u[18] = opacity as f32;
            u[19] = f32::from(mask.is_some());
        })
    }
    fn merge(
        &mut self,
        src: Surface,
        dst: Surface,
        mode: &str,
        opacity: f64,
        mask: Option<Surface>,
    ) -> Result<Surface, String> {
        if self.scene.integrated_blur
            && mode == "normal"
            && (!self.scene.float_compositing || opacity < 1.)
        {
            return self.replace_region(29., src, dst, opacity, mask);
        }
        if mode != "normal" || self.scene.float_compositing {
            let out = self.compose(src, dst, mode, opacity, mask)?;
            self.frame.release(&[dst]);
            return Ok(out);
        }
        let mut inputs = vec![src, src];
        inputs.extend(mask);
        let mut u = parameters(dst.rect, &inputs);
        u[16..20].copy_from_slice(&[15., 0., opacity as f32, f32::from(mask.is_some())]);
        self.frame.draw(dst, u, &inputs, true, None)?;
        Ok(dst)
    }
    fn paint_over(
        &mut self,
        n: &GpuNode,
        paint: &GpuPaint,
        mask: Surface,
        dst: Surface,
        sample: usize,
    ) -> Result<Surface, String> {
        self.paint_over_opacity(n, paint, mask, dst, sample, 0.)
    }
    fn paint_over_opacity(
        &mut self,
        n: &GpuNode,
        paint: &GpuPaint,
        mask: Surface,
        dst: Surface,
        sample: usize,
        post_byte_opacity: f32,
    ) -> Result<Surface, String> {
        if !self.scene.float_compositing
            && paint.blend == "normal"
            && let Some(color) = paint.constant_color()
        {
            let rgb = rgb(self.scene, color)?;
            let alpha = self.scene.colors.get(color).map_or(1., |c| c[3]);
            let source = Pixel::rgba(rgb[0], rgb[1], rgb[2], alpha).opacity(paint.opacity as f32);
            let out = self.frame.run(35., dst.rect, &[dst, mask], |u| {
                u[28..32].copy_from_slice(&source.0)
            })?;
            self.frame.release(&[dst]);
            return Ok(out);
        }
        if paint.figma_gradient && sample < 4 && !self.scene.float_compositing {
            let gradient = futureox_design_kernel::figma_gradient::from_paint(paint)?;
            let lookup = self
                .frame
                .upload(Rect::new(0, 0, 1024, 2), gradient.lookup_bytes())?;
            let values = futureox_design_kernel::figma_gradient::field_with_raster(
                n.rect,
                n.matrix,
                n.size,
                paint,
                sample,
                self.scene.software_raster,
            )?;
            let field = self.frame.upload_parameters(n.rect, &values)?;
            let out = self
                .frame
                .run(42., dst.rect, &[dst, mask, lookup, field], |u| {
                    u[32] = paint.opacity as f32;
                    u[33] = post_byte_opacity;
                    u[52..56].copy_from_slice(&[
                        n.rect.x as f32,
                        n.rect.y as f32,
                        n.rect.w as f32,
                        n.rect.h as f32,
                    ]);
                })?;
            self.frame.release(&[dst, lookup, field]);
            return Ok(out);
        }
        let source = self.paint(n, paint, mask, sample)?;
        let out = self.merge(source, dst, &paint.blend, 1., None)?;
        self.frame.release(&[source]);
        Ok(out)
    }
    fn interpolate(
        &mut self,
        src: Surface,
        dst: Surface,
        opacity: f64,
        mask: Option<Surface>,
    ) -> Result<Surface, String> {
        self.replace_region(28., src, dst, opacity, mask)
    }
    // Snapshot only the affected backdrop region. This avoids a full-viewport
    // read/replace for every tiny translucent or pass-through sibling.
    fn replace_region(
        &mut self,
        mode: f32,
        src: Surface,
        dst: Surface,
        opacity: f64,
        mask: Option<Surface>,
    ) -> Result<Surface, String> {
        let mut region = src.rect.intersect(dst.rect);
        if let Some(mask) = mask {
            region = region.intersect(mask.rect);
        }
        if region.empty() || opacity <= 0. {
            return Ok(dst);
        }
        let snapshot = self.copy(dst, region)?;
        let mut inputs = vec![src, snapshot];
        inputs.extend(mask);
        let mut u = parameters(dst.rect, &inputs);
        u[16..20].copy_from_slice(&[
            mode,
            if mode == 28. { 1. } else { 0. },
            opacity as f32,
            f32::from(mask.is_some()),
        ]);
        self.frame
            .draw_region(dst, u, &inputs, false, None, Some(region))?;
        self.frame.release(&[snapshot]);
        Ok(dst)
    }
    // ---- Fused coherent-plane assembly ------------------------------------
    // Every helper below replays four per-plane draws that shared one
    // rectangle, one uniform block and one stream position with a single MRT
    // draw. `plane_set` returns `None` whenever that invariant does not hold,
    // and the caller keeps the historical per-plane loop.
    fn plane_fusion(&self) -> bool {
        self.frame.plane_fusion()
    }
    fn plane_set(surfaces: &[Surface]) -> Option<[Surface; 4]> {
        Frame::plane_set(surfaces)
    }
    /// Mode-35 constant-paint over for four coherent planes. `None` keeps the
    /// historical per-plane `paint_over` sequence.
    fn paint_over_planes(
        &mut self,
        paint: &GpuPaint,
        masks: &[Surface; 4],
        planes: [Surface; 4],
    ) -> Result<Option<[Surface; 4]>, String> {
        if self.scene.float_compositing || paint.blend != "normal" {
            return Ok(None);
        }
        let Some(color) = paint.constant_color() else {
            return Ok(None);
        };
        let rgb = rgb(self.scene, color)?;
        let alpha = self.scene.colors.get(color).map_or(1., |c| c[3]);
        let source = Pixel::rgba(rgb[0], rgb[1], rgb[2], alpha).opacity(paint.opacity as f32);
        let mut u = parameters(planes[0].rect, &[planes[0], masks[0]]);
        u[16] = 35.;
        u[28..32].copy_from_slice(&source.0);
        Ok(Some(self.frame.solid_over_planes(planes, *masks, u)?))
    }
    /// Mode-3 compose of four coherent planes.
    fn compose_planes(
        &mut self,
        sources: [Surface; 4],
        destinations: [Surface; 4],
        mode: &str,
        opacity: f64,
        masks: Option<[Surface; 4]>,
    ) -> Result<[Surface; 4], String> {
        let b = blend(mode)?;
        let mut inputs = vec![sources[0], destinations[0]];
        inputs.extend(masks.map(|masks| masks[0]));
        let mut u = parameters(destinations[0].rect, &inputs);
        u[16] = 3.;
        u[17] = b;
        u[18] = opacity as f32;
        u[19] = f32::from(masks.is_some());
        let masks = masks.unwrap_or_else(|| self.frame.blank_planes());
        self.frame.compose3_planes(sources, destinations, masks, u)
    }
    /// Mode-28/29 region replacement of four coherent planes: one fused copy
    /// of the backdrop snapshots, then one fused replace draw.
    fn replace_region_planes(
        &mut self,
        mode: f32,
        sources: [Surface; 4],
        destinations: [Surface; 4],
        opacity: f64,
        masks: Option<[Surface; 4]>,
    ) -> Result<[Surface; 4], String> {
        let mut region = sources[0].rect.intersect(destinations[0].rect);
        if let Some(masks) = masks {
            region = region.intersect(masks[0].rect);
        }
        if region.empty() || opacity <= 0. {
            return Ok(destinations);
        }
        let snapshots = self.frame.copy_planes(destinations, region)?;
        let mut inputs = vec![sources[0], snapshots[0]];
        inputs.extend(masks.map(|masks| masks[0]));
        let mut u = parameters(destinations[0].rect, &inputs);
        u[16..20].copy_from_slice(&[
            mode,
            if mode == 28. { 1. } else { 0. },
            opacity as f32,
            f32::from(masks.is_some()),
        ]);
        let masks = masks.unwrap_or_else(|| self.frame.blank_planes());
        self.frame
            .replace_planes(sources, snapshots, masks, destinations, u, region)?;
        self.frame.release(&snapshots);
        Ok(destinations)
    }
    fn interpolate_planes(
        &mut self,
        sources: [Surface; 4],
        destinations: [Surface; 4],
        opacity: f64,
        masks: Option<[Surface; 4]>,
    ) -> Result<[Surface; 4], String> {
        self.replace_region_planes(28., sources, destinations, opacity, masks)
    }
    /// Same decision tree as `merge`, replayed as one MRT draw. `None` keeps
    /// the historical per-plane loop (float surfaces).
    fn merge_planes(
        &mut self,
        sources: [Surface; 4],
        destinations: [Surface; 4],
        mode: &str,
        opacity: f64,
        masks: Option<[Surface; 4]>,
    ) -> Result<Option<[Surface; 4]>, String> {
        if self.scene.float_compositing {
            return Ok(None);
        }
        if self.scene.integrated_blur && mode == "normal" {
            return Ok(Some(self.replace_region_planes(
                29.,
                sources,
                destinations,
                opacity,
                masks,
            )?));
        }
        if mode != "normal" {
            return Ok(Some(self.compose_planes(
                sources,
                destinations,
                mode,
                opacity,
                masks,
            )?));
        }
        let mut inputs = vec![sources[0], sources[0]];
        inputs.extend(masks.map(|masks| masks[0]));
        let mut u = parameters(destinations[0].rect, &inputs);
        u[16..20].copy_from_slice(&[15., 0., opacity as f32, f32::from(masks.is_some())]);
        let mut region = sources[0].rect.intersect(destinations[0].rect);
        if let Some(masks) = masks {
            region = region.intersect(masks[0].rect);
        }
        if region.empty() {
            return Ok(Some(destinations));
        }
        let mask_planes = masks.unwrap_or_else(|| self.frame.blank_planes());
        self.frame
            .merge15_planes(sources, mask_planes, destinations, u, Some(region))?;
        Ok(Some(destinations))
    }
    fn configure_paint(
        &self,
        u: &mut [f32; 256],
        n: &GpuNode,
        p: &GpuPaint,
        sample: usize,
    ) -> Result<(), String> {
        u[20..24].copy_from_slice(&[
            n.inverse.0[0] as f32,
            n.inverse.0[1] as f32,
            n.inverse.0[2] as f32,
            n.inverse.0[3] as f32,
        ]);
        u[24..28].copy_from_slice(&[
            n.inverse.0[4] as f32,
            n.inverse.0[5] as f32,
            n.size[0] as f32,
            n.size[1] as f32,
        ]);
        u[180..184].copy_from_slice(&[
            n.matrix.0[0] as f32,
            n.matrix.0[1] as f32,
            n.matrix.0[2] as f32,
            n.matrix.0[3] as f32,
        ]);
        u[184..186].copy_from_slice(
            &[
                [-0.125, -0.375],
                [0.375, -0.125],
                [-0.375, 0.125],
                [0.125, 0.375],
                [0., 0.],
            ][sample],
        );
        let kind = ["solid", "linear", "radial", "image", "angular", "diamond"]
            .iter()
            .position(|k| *k == p.kind)
            .ok_or("Unknown paint kind")?;
        if let Some(t) = p.transform {
            for (i, v) in t.inverse()?.0.iter().enumerate() {
                u[244 + i] = *v as f32;
            }
            u[250] = 1.;
        }
        let color = rgb(self.scene, &p.color)?;
        u[187] = f32::from(sample < 4 && !self.scene.float_compositing);
        u[241] = self.scene.colors.get(&p.color).map_or(1., |c| c[3]);
        u[28..32].copy_from_slice(&[kind as f32, color[0], color[1], color[2]]);
        if kind == 0 && sample < 4 && !self.scene.float_compositing {
            u[186] = 1.;
            u[192..196].copy_from_slice(
                &futureox_design_kernel::paint::solid_rgba8(&p.color, p.opacity as f32)?.0,
            );
        }
        if kind == 3
            && (p.adjust.as_ref().is_some_and(|a| !a.is_identity())
                || p.tile.as_ref().is_some_and(|tile| tile.is_active()))
        {
            u[186] = 1.;
        } else if kind == 3 && p.sketch_cover_fill_footprint {
            u[186] = -1.;
        }
        if p.stops.len() > futureox_design_kernel::capacity::gradient_stops_limit() {
            return Err("Gradient stop budget exceeded".into());
        }
        let fit = ["cover", "contain", "stretch"]
            .iter()
            .position(|f| *f == p.fit)
            .ok_or("Invalid image fit")?;
        u[32..36].copy_from_slice(&[
            p.opacity as f32,
            p.angle.to_radians() as f32,
            // Gradients use the otherwise image-only fit slot. Match the
            // working space and interpolation encoding in the Web client.
            if let Some(mode) = p
                .color_interpolation
                .filter(|_| matches!(kind, 1 | 2 | 4 | 5))
            {
                let space = self
                    .scene
                    .color_management
                    .map_or(0, |s| if s.uses_encoded_p3() { 2 } else { 1 });
                let polar = mode == futureox_design_kernel::scene::GradientInterpolation::Oklch;
                if mode == futureox_design_kernel::scene::GradientInterpolation::Rgb {
                    -7.
                } else {
                    -((1 + i32::from(polar) + 2 * space) as f32)
                }
            } else {
                fit as f32
            },
            p.stops.len() as f32,
        ]);
        let (sin, cos) = p.angle.to_radians().sin_cos();
        u[196..200].copy_from_slice(&[cos as f32, sin as f32, (cos.abs() + sin.abs()) as f32, 0.]);
        if let Some(plane) = p.gradient_plane {
            u[200..204].copy_from_slice(&[plane[0] as f32, plane[1] as f32, plane[2] as f32, 1.]);
            u[204..208].copy_from_slice(&[n.rect.x as f32, n.rect.y as f32, 0., 0.]);
        }
        let stop_count = p.stops.len();
        if stop_count <= 32 {
            let already_sorted = p
                .stops
                .windows(2)
                .all(|pair| pair[0].offset.total_cmp(&pair[1].offset).is_le());
            let order = (!already_sorted).then(|| {
                let mut order = [0usize; 32];
                for (index, slot) in order.iter_mut().take(stop_count).enumerate() {
                    *slot = index;
                }
                order[..stop_count]
                    .sort_by(|&a, &b| p.stops[a].offset.total_cmp(&p.stops[b].offset));
                order
            });
            for i in 0..stop_count {
                let s = &p.stops[order.as_ref().map_or(i, |order| order[i])];
                let color = rgb(self.scene, &s.color)?;
                u[208 + i] = self.scene.colors.get(&s.color).map_or(1., |c| c[3]);
                u[52 + i * 4..56 + i * 4].copy_from_slice(&[
                    s.offset as f32,
                    color[0],
                    color[1],
                    color[2],
                ]);
            }
        }
        let spread_non_pad = p
            .spread_method
            .is_some_and(|spread| spread != futureox_design_kernel::scene::GradientSpread::Pad);
        // Keep the gradient tag separate from WebGPU's coverage word (251).
        // Fixed-point words are nonnegative and Sketch reserves -1.
        u[199] = match p.spread_method {
            Some(futureox_design_kernel::scene::GradientSpread::Repeat) => -2.,
            Some(futureox_design_kernel::scene::GradientSpread::Reflect) => -3.,
            _ => 0.,
        };
        if let Some(fixed) = &p.fixed_gradient
            && !spread_non_pad
        {
            for (i, word) in fixed.words.iter().enumerate() {
                for j in 0..4 {
                    u[196 + i * 4 + j] = f32::from(word[j]);
                }
            }
            u[252] = fixed.bits as f32;
            u[253] = 0.;
            u[254] = 0.;
        }
        if p.sketch_gradient {
            u[60..146].copy_from_slice(futureox_design_kernel::sketch_gradient::phase_uniforms());
            u[199] = -1.;
        }
        if let Some(projection) = p.paint_projection {
            pack_paint_projection(u, projection);
        }
        Ok(())
    }
    fn paint(
        &mut self,
        n: &GpuNode,
        p: &GpuPaint,
        mask: Surface,
        sample: usize,
    ) -> Result<Surface, String> {
        let mut inputs = vec![mask];
        let mut atlased_image = false;
        if p.kind == "image" {
            let uri = p.image.as_deref().unwrap_or("");
            let dims = self.image_dims.get(uri).copied().ok_or("Missing image")?;
            let level = self.paint_level(n, p, dims);
            let adjust = image_adjust_tag(p.adjust.as_ref());
            let key = image_key(uri, level, adjust.as_deref());
            let image = *self
                .images
                .get(key.as_ref())
                .ok_or("Missing image texture")?;
            let origin = self
                .image_slots
                .get(key.as_ref())
                .copied()
                .unwrap_or([0, 0]);
            atlased_image = origin != [0, 0];
            inputs.push(image);
            if self.scene.float_compositing || sample < 4 {
                let sketch_bitmap = !self.mips
                    && p.sketch_bitmap_sampling
                    && p.adjust.as_ref().is_none_or(|adjust| adjust.is_identity());
                let motion_axis = sketch_bitmap
                    .then_some(n.sketch_motion_phase_axis)
                    .flatten();
                let key = ImageGridKey {
                    node: n.id.clone(),
                    fit: p.fit.clone(),
                    transform: p.transform.map(|m| m.0.map(f64::to_bits)),
                    paint_projection: p
                        .paint_projection
                        .map(|proj| proj.inverse.map(f64::to_bits)),
                    width: image.rect.w,
                    height: image.rect.h,
                    sample: if self.scene.float_compositing {
                        sample
                    } else {
                        4
                    },
                    level,
                    sketch_bitmap,
                    motion_axis,
                };
                let known = self.image_grids.get(&key).copied();
                let grid = if let Some((old_sample, grid)) = known.filter(|(old, _)| *old == sample)
                {
                    debug_assert_eq!(old_sample, sample);
                    grid
                } else {
                    let phase = (sample < 4).then_some(sample);
                    let values = if self.scene.float_compositing {
                        // Large axis-aligned bitmap layers keep two address rows.
                        // Rotated and patterned fills still receive the dense grid.
                        p.image_sampling_field_with_sketch_sampling(
                            n.rect,
                            n.matrix,
                            n.size,
                            dims,
                            phase,
                            level,
                            origin,
                            sketch_bitmap,
                            motion_axis,
                        )?
                    } else {
                        p.image_byte_sampling_field_placed(
                            n.rect, n.matrix, n.size, dims, phase, level, origin,
                        )?
                    };
                    let compact = (!self.scene.float_compositing && values.get(3) == Some(&1.))
                        || (self.scene.float_compositing && values.get(3) == Some(&-1.));
                    let grid = if let Some((_, grid)) = known {
                        // Only the next sample's addresses change. All previous
                        // reads are encoded before this ordered queue update.
                        self.frame.rewrite_parameters(grid, &values)?;
                        grid
                    } else {
                        let field_rect = if compact {
                            Rect::new(0, 0, n.rect.w.max(n.rect.h), 2)
                        } else {
                            n.rect
                        };
                        self.frame.upload_parameters(field_rect, &values)?
                    };
                    self.image_grids.insert(key, (sample, grid));
                    grid
                };
                inputs.extend([mask, grid]);
            }
        }
        if self.scene.float_compositing
            && matches!(p.kind.as_str(), "linear" | "radial" | "angular" | "diamond")
        {
            let key = GradientGridKey {
                node: n.id.clone(),
                kind: p.kind.clone(),
                angle: p.angle.to_bits(),
                transform: p.transform.map(|m| m.0.map(f64::to_bits)),
                paint_projection: p
                    .paint_projection
                    .map(|proj| proj.inverse.map(f64::to_bits)),
                offsets: p.stops.iter().map(|s| s.offset.to_bits()).collect(),
                sample,
            };
            let grid = if let Some(grid) = self.gradient_grids.get(&key) {
                *grid
            } else {
                let values = p.gradient_sampling_grid(
                    n.rect,
                    n.matrix,
                    n.size,
                    (sample < 4).then_some(sample),
                )?;
                let grid = self.frame.upload_linear(n.rect, &values)?;
                self.gradient_grids.insert(key, grid);
                grid
            };
            inputs.extend([mask, mask, grid]);
        }
        if p.stops.len() > 32
            && matches!(p.kind.as_str(), "linear" | "radial" | "angular" | "diamond")
        {
            let mut stops: Vec<_> = p.stops.iter().collect();
            stops.sort_by(|a, b| a.offset.total_cmp(&b.offset));
            if stops.len() > futureox_design_kernel::capacity::gradient_stops_limit() {
                return Err("Gradient stop budget exceeded".into());
            }
            let mut values = vec![0f32; stops.len() * 8];
            for (i, s) in stops.iter().enumerate() {
                let color = rgb(self.scene, &s.color)?;
                values[i * 4..i * 4 + 4].copy_from_slice(&[
                    s.offset as f32,
                    color[0],
                    color[1],
                    color[2],
                ]);
                values[stops.len() * 4 + i * 4] =
                    self.scene.colors.get(&s.color).map_or(1., |c| c[3]);
            }
            let table = self
                .frame
                .upload_parameters(Rect::new(0, 0, stops.len() as u32, 2), &values)?;
            if inputs.len() == 1 {
                inputs.push(table);
            } else {
                inputs[1] = table;
            }
        }
        let out = self.frame.acquire(n.rect)?;
        let mut u = parameters(n.rect, &inputs);
        u[16] = 2.;
        self.configure_paint(&mut u, n, p, sample)?;
        if atlased_image {
            u[186] = 1.;
        }
        // Compact float rows are indexed from the node origin, matching the
        // hosted WebGPU rewrite of linearImage. Dense fields keep u(0).
        if self.scene.float_compositing
            && p.paint_projection.is_none()
            && let Some(grid) = inputs.get(3)
            && grid.rect.h == 2
            && n.rect.h > 2
            && grid.rect.w == n.rect.w.max(n.rect.h)
        {
            u[204] = n.rect.x as f32;
            u[205] = n.rect.y as f32;
        }
        self.frame.draw(out, u, &inputs, false, None)?;
        Ok(out)
    }
    fn batch(
        &mut self,
        instances: &[BatchInstance],
        targets: &[Surface],
        clip: Option<&[Surface]>,
    ) -> Result<(), String> {
        let mut data = Vec::with_capacity(instances.len() * 20);
        for instance in instances {
            let r = instance.rect;
            let b = r.intersect(targets[0].rect);
            if b.empty() {
                continue;
            }
            let (first, count, bands, flags, bounds) = match instance.shape {
                BatchShape::Winding {
                    first,
                    count,
                    bands,
                    even_odd,
                } => {
                    if count == 0 {
                        continue;
                    }
                    (
                        first as f32,
                        count as f32,
                        bands,
                        f32::from(even_odd),
                        [0.; 4],
                    )
                }
                // Flag 2 selects the exact axis-aligned rectangle test; bit 0
                // still records the fill rule the single-path shader shares.
                BatchShape::Rect { bounds, even_odd } => {
                    (0., 0., -1., 2. + f32::from(even_odd), bounds)
                }
                // Flag 4 selects the shared sampled interval program evaluator.
                BatchShape::Area { first } => (first as f32, 0., -1., 4., [0.; 4]),
            };
            let color = instance.color;
            data.extend([
                r.x as f32, r.y as f32, r.w as f32, r.h as f32, first, count, bands, flags,
                bounds[0], bounds[1], bounds[2], bounds[3], color[0], color[1], color[2], color[3],
                b.x as f32, b.y as f32, b.w as f32, b.h as f32,
            ]);
        }
        if data.is_empty() {
            return Ok(());
        }
        let range = self.frame.add_instances(&data)?;
        // Every scene path allocates the four coherent sample planes at one
        // rectangle (scope targets, scoped layers and masks all reuse the same
        // rect), so the batch becomes a single MRT pass: each attachment gets
        // exactly the writes of the single-plane pass it replaces, and a zero
        // output blends to the untouched destination where the old pass
        // discarded. Mismatched rectangles keep the per-plane loop below.
        let aligned = targets.iter().all(|t| t.rect == targets[0].rect)
            && clip.is_none_or(|c| c.iter().all(|s| s.rect == c[0].rect));
        if aligned {
            let inputs = clip.unwrap_or(&[]);
            let mut u = parameters(targets[0].rect, inputs);
            u[36] = range.0 as f32;
            u[37] = 0.;
            if clip.is_some() {
                u[19] = 1.;
            }
            let planes = [targets[0], targets[1], targets[2], targets[3]];
            return self.frame.draw_instances_planes(planes, u, inputs, range);
        }
        for i in 0..4 {
            let mut u = parameters(targets[i].rect, &[]);
            u[36] = range.0 as f32;
            u[37] = i as f32;
            let inputs = if let Some(clip) = clip {
                let r = clip[i].rect;
                u[12..16].copy_from_slice(&[r.x as f32, r.y as f32, r.w as f32, r.h as f32]);
                u[19] = 1.;
                vec![clip[i]; 3]
            } else {
                Vec::new()
            };
            self.frame.draw(targets[i], u, &inputs, true, Some(range))?;
        }
        Ok(())
    }
    fn draw_list(
        &mut self,
        ids: &[String],
        targets: Vec<Surface>,
        clip: Option<&[Surface]>,
        depth: usize,
    ) -> Result<Vec<Surface>, String> {
        self.draw_list_inner(ids, targets, clip, depth, false)
    }
    fn draw_list_inner(
        &mut self,
        ids: &[String],
        mut targets: Vec<Surface>,
        clip: Option<&[Surface]>,
        depth: usize,
        omit_optics: bool,
    ) -> Result<Vec<Surface>, String> {
        if depth > 64 {
            return Err("Native GPU scene nesting exceeds 64".into());
        }
        let scene = self.scene;
        // Pure pass-through scopes have no rendering boundary. Flatten only
        // those scopes so adjacent leaves can share a batch without reordering.
        let mut expanded = Vec::new();
        let mut pending: Vec<_> = ids.iter().rev().map(|id| (id, depth)).collect();
        let mut visited = 0;
        while let Some((id, level)) = pending.pop() {
            visited += 1;
            if level > 64 || visited > 20000 {
                return Err("Native GPU scene nesting exceeds its work budget".into());
            }
            let flatten = scene.nodes.get(id).is_some_and(|n| {
                n.passthrough
                    && n.opacity == 1.
                    && !n.clip
                    && n.fills.is_empty()
                    && n.strokes.is_empty()
                    && n.effects.is_empty()
                    && n.mask_id.is_none()
            });
            if flatten {
                pending.extend(
                    scene.nodes[id]
                        .children
                        .iter()
                        .rev()
                        .map(|id| (id, level + 1)),
                );
            } else {
                expanded.push(id.clone());
            }
        }
        let ids = &expanded;
        let mut at = 0;
        let mut optical_prefix: Option<(&str, Vec<Surface>)> = None;
        let mut paint_before: Option<&String> = None;
        while at < ids.len() {
            if optical_prefix
                .as_ref()
                .is_some_and(|(next, _)| *next != ids[at])
            {
                if let Some((_, surfaces)) = optical_prefix.take() {
                    self.frame.release(&surfaces);
                }
                paint_before = None;
            }
            if let Some(prev) = paint_before.take()
                && let Some((_, base)) = &mut optical_prefix
            {
                *base = self.draw_list_inner(
                    std::slice::from_ref(prev),
                    std::mem::take(base),
                    clip,
                    depth,
                    true,
                )?;
            }
            let Some(n) = scene.nodes.get(&ids[at]) else {
                at += 1;
                continue;
            };
            at += 1;
            if n.opacity <= 0. {
                continue;
            }
            // A leaf that paints nothing cannot change any sample plane: every
            // write the historical path makes for it is an exact no-op (four
            // clears of fresh layers, then a source-over of the all-zero layer
            // onto the backdrop, which keeps the destination bit for bit at
            // any opacity because both mode 15 and mode 29 are premultiplied
            // over). Skip the eight passes. Nodes that fade an empty layer
            // through mode 28 (pass-through interpolation), blend something
            // other than normal, or composite floats keep the old path.
            if self.plane_fusion()
                && !scene.float_compositing
                && n.opacity == 1.
                && n.blend == "normal"
                && !n.passthrough
                && !n.mask
                && n.mask_id.is_none()
                && n.tint.is_none()
                && !n.clip
                && n.texture_replay.is_none()
                && n.children.is_empty()
                && n.effects.is_empty()
                && n.strokes.is_empty()
                && n.fills.iter().all(|paint| !paint.visible)
            {
                continue;
            }
            let has_prior = optical_prefix.is_some();
            if !omit_optics
                && let Some(next) = n
                    .optical_prefix_next
                    .as_deref()
                    .filter(|next| ids.get(at).is_some_and(|id| id == next))
            {
                if let Some(prefix) = &mut optical_prefix {
                    prefix.0 = next;
                } else if futureox_design_kernel::scene::selected_backdrop(&n.effects).is_some() {
                    let planes = targets
                        .iter()
                        .map(|s| self.frame.snapshot(*s))
                        .collect::<Result<Vec<_>, _>>()?;
                    optical_prefix = Some((next, planes));
                }
                if optical_prefix.is_some() && (!n.fills.is_empty() || !n.strokes.is_empty()) {
                    paint_before = Some(&ids[at - 1]);
                }
            }
            if self.replay_texture(n, &mut targets, clip)? {
                continue;
            }
            if !scene.float_compositing {
                // One ordered run of independent solid leaves becomes one
                // instanced pass. Leaves that own an opaque centre stroke add
                // a second ordered record. The frame's fixed instance budget
                // bounds the run; overflow keeps the ordinary draws.
                let capacity = self.frame.instance_capacity();
                let sampled_areas = self.frame.instanced_area_batch();
                let mut instances: Vec<BatchInstance> = Vec::new();
                if self.inherited_tints.is_empty()
                    && leaf_instances(scene, n, sampled_areas, &mut instances)?
                {
                    let mut end = at;
                    while end < ids.len() {
                        let Some(next) = scene.nodes.get(&ids[end]) else {
                            break;
                        };
                        let before = instances.len();
                        if !leaf_instances(scene, next, sampled_areas, &mut instances)? {
                            instances.truncate(before);
                            break;
                        }
                        if instances.len() > capacity {
                            instances.truncate(before);
                            break;
                        }
                        end += 1;
                    }
                    if end - at + 1 >= 8 && instances.len() <= capacity {
                        self.batch(&instances, &targets, clip)?;
                        at = end;
                        continue;
                    }
                }
            }
            if !scene.float_compositing
                && n.opacity == 1.
                && n.blend == "normal"
                && n.tint.is_none()
                && n.tints.is_empty()
                && self.inherited_tints.is_empty()
                && n.fills
                    .first()
                    .is_some_and(|p| p.opacity == 1. && p.kind != "image" && !p.figma_gradient)
                && n.children.is_empty()
                && n.effects.is_empty()
                && n.strokes.is_empty()
                && n.fills.len() == 1
                && n.fills[0].blend == "normal"
                && n.fills[0].stops.len() <= 32
            {
                // Coherent paint is already quantized before source-over. A
                // single translucent paint needs no isolated temporary layer.
                for i in 0..4 {
                    let mask = self.mask(&n.fill, i)?;
                    let image = if n.fills[0].kind == "image" {
                        *self
                            .images
                            .get(n.fills[0].image.as_deref().unwrap_or(""))
                            .ok_or("Missing image")?
                    } else {
                        mask
                    };
                    let mut inputs = vec![mask, image];
                    if let Some(c) = clip {
                        inputs.push(c[i]);
                    }
                    let mut u = parameters(targets[i].rect, &inputs);
                    self.configure_paint(&mut u, n, &n.fills[0], i)?;
                    u[16..20].copy_from_slice(&[16., 0., 1., f32::from(clip.is_some())]);
                    self.frame.draw(targets[i], u, &inputs, true, None)?;
                }
                continue;
            }
            if !scene.float_compositing
                && !scene.software_raster
                && n.opacity == 1.
                && n.blend == "normal"
                && !n.passthrough
                && !n.mask
                && n.mask_id.is_none()
                && n.tint.is_none()
                && n.tints.is_empty()
                && self.inherited_tints.is_empty()
                && n.children.is_empty()
                && n.effects.is_empty()
                && n.strokes.is_empty()
                && n.fills.len() == 1
                && n.fills[0].visible
                && n.fills[0].blend == "normal"
                && (!n.fills[0].figma_gradient || n.direct_partial_gradient)
            {
                let paint = &n.fills[0];
                for i in 0..4 {
                    let mask = self.mask(&n.fill, i)?;
                    let (coverage, owned) = if let Some(parent) = clip {
                        let combined = self.combine(mask, parent[i], n.rect, false)?;
                        (combined, Some(combined))
                    } else {
                        (mask, None)
                    };
                    targets[i] = self.paint_over(n, paint, coverage, targets[i], i)?;
                    if let Some(extra) = owned {
                        self.frame.release(&[extra]);
                    }
                }
                continue;
            }
            // Same isolating gradient group as the CPU export: quantize the
            // opaque measured gradient, then scale those bytes by group opacity.
            if !scene.float_compositing
                && !scene.software_raster
                && n.opacity > 0.
                && n.opacity < 1.
                && !n.passthrough
                && n.blend == "normal"
                && n.mask_id.is_none()
                && !n.mask
                && n.tint.is_none()
                && n.tints.is_empty()
                && self.inherited_tints.is_empty()
                && n.fills.is_empty()
                && n.strokes.is_empty()
                && n.effects.is_empty()
                && n.children.len() == 1
                && scene.nodes.get(&n.children[0]).is_some_and(|child| {
                    !child.passthrough
                        && child.opacity == 1.
                        && child.blend == "normal"
                        && !child.mask
                        && child.mask_id.is_none()
                        && child.children.is_empty()
                        && child.strokes.is_empty()
                        && child.effects.is_empty()
                        && child.fills.len() == 1
                        && child.fills[0].visible
                        && child.fills[0].figma_gradient
                        && child.fills[0].opacity == 1.
                        && child.fills[0].blend == "normal"
                })
            {
                let opacity = n.opacity as f32;
                let clip_group = n.clip;
                let child = &scene.nodes[n.children[0].as_str()];
                let child_rect = child.rect;
                for i in 0..4 {
                    let child_mask = self.mask(&child.fill, i)?;
                    let mut coverage = child_mask;
                    let mut owned = None;
                    if clip_group {
                        let group_mask = self.mask(&n.fill, i)?;
                        let next = self.combine(coverage, group_mask, child_rect, false)?;
                        owned = Some(next);
                        coverage = next;
                    }
                    if let Some(parent) = clip {
                        let next = self.combine(coverage, parent[i], child_rect, false)?;
                        if let Some(previous) = owned.take() {
                            self.frame.release(&[previous]);
                        }
                        owned = Some(next);
                        coverage = next;
                    }
                    targets[i] = self.paint_over_opacity(
                        child,
                        &child.fills[0],
                        coverage,
                        targets[i],
                        i,
                        opacity,
                    )?;
                    if let Some(extra) = owned {
                        self.frame.release(&[extra]);
                    }
                }
                continue;
            }
            let needs_mask = !n.fills.is_empty()
                || n.clip
                || n.strokes.iter().any(|s| s.align != "center")
                || n.effects
                    .iter()
                    .any(|e| e.kind == "glass" || e.kind == "background-blur");
            let masks = (0..if needs_mask { 4 } else { 0 })
                .map(|i| self.mask(&n.fill, i))
                .collect::<Result<Vec<_>, _>>()?;
            let mask_id = n.mask_id.as_ref();
            if n.passthrough
                && n.opacity == 1.
                && mask_id.is_none()
                && n.fills.is_empty()
                && n.strokes.is_empty()
                && n.effects.is_empty()
            {
                let combined = match (n.clip, clip) {
                    (true, Some(clip_surfaces)) => Some(
                        (0..4)
                            .map(|i| self.combine(masks[i], clip_surfaces[i], n.rect, false))
                            .collect::<Result<Vec<_>, _>>()?,
                    ),
                    _ => None,
                };
                targets = self.draw_list(
                    &n.children,
                    targets,
                    combined
                        .as_deref()
                        .or(if n.clip { Some(&masks[..]) } else { clip }),
                    depth + 1,
                )?;
                if let Some(combined) = combined {
                    self.frame.release(&combined);
                }
                continue;
            }
            let in_place = clip.is_none()
                && mask_id.is_none()
                && n.opacity == 1.
                && n.blend == "normal"
                && !n.passthrough
                && n.effects.is_empty()
                && n.strokes.is_empty()
                && n.clip
                && n.fills.first().is_some_and(|p| {
                    p.visible
                        && p.opacity == 1.
                        && p.blend == "normal"
                        && p.kind != "image"
                        && scene.colors.get(&p.color).is_none_or(|c| c[3] == 1.)
                        && p.stops
                            .iter()
                            .all(|s| scene.colors.get(&s.color).is_none_or(|c| c[3] == 1.))
                });
            if in_place {
                let fused_in_place = self.plane_fusion()
                    && !scene.float_compositing
                    && n.fills
                        .iter()
                        .all(|p| p.blend == "normal" && p.constant_color().is_some())
                    && Self::plane_set(&targets).is_some()
                    && Self::plane_set(&masks).is_some();
                if fused_in_place {
                    let mut planes = Self::plane_set(&targets).unwrap();
                    let mask_planes = Self::plane_set(&masks).unwrap();
                    for paint in &n.fills {
                        let Some(next) = self.paint_over_planes(paint, &mask_planes, planes)?
                        else {
                            return Err("Fused paint lost its constant colour".into());
                        };
                        self.frame.release(&planes);
                        planes = next;
                    }
                    targets = planes.to_vec();
                } else {
                    for i in 0..4 {
                        for p in &n.fills {
                            targets[i] = self.paint_over(n, p, masks[i], targets[i], i)?;
                        }
                    }
                }
                targets = self.draw_list(&n.children, targets, Some(&masks), depth + 1)?;
                continue;
            }
            let mut layers =
                if self.plane_fusion() && !scene.float_compositing && targets.len() == 4 {
                    if n.passthrough {
                        match Self::plane_set(&targets) {
                            Some(planes) => self.frame.copy_planes(planes, n.rect)?.to_vec(),
                            None => targets
                                .iter()
                                .map(|s| self.copy(*s, n.rect))
                                .collect::<Result<Vec<_>, _>>()?,
                        }
                    } else {
                        self.frame.empty_planes(n.rect)?.to_vec()
                    }
                } else {
                    targets
                        .iter()
                        .map(|s| {
                            if n.passthrough {
                                self.copy(*s, n.rect)
                            } else {
                                self.frame.empty(n.rect)
                            }
                        })
                        .collect::<Result<Vec<_>, _>>()?
                };
            let mut coverage: Option<Vec<Surface>> = None;
            if !omit_optics
                && let Some(fx) = futureox_design_kernel::scene::selected_backdrop(&n.effects)
            {
                let cropped = fx.kind == "background-blur";
                let b = n.backdrop_box;
                let frost = n
                    .glass_shape
                    .as_ref()
                    .and_then(|_| fx.sketch_frost_aperture(n.matrix, b));
                let capture = if cropped {
                    Rect::new(b[0] as i32, b[1] as i32, b[2] as u32, b[3] as u32)
                } else {
                    frost.unwrap_or(n.rect)
                };
                // Fractional capture origins are shader coordinates, not texture
                // dimensions. Preserve their phase exactly, as the browser does.
                let inputs = match (has_prior, optical_prefix.as_ref()) {
                    (true, Some((_, surfaces))) => surfaces,
                    _ => &targets,
                };
                // The first sample past a fractional rectangle edge can still
                // lie inside the backing data. A second column restores the
                // ordinary clamp for every subsequent tap of the tent.
                let right = b[0] + f64::from(capture.w);
                let edge = right.floor();
                let trailing = cropped
                    && !fx.sketch_backdrop
                    && fx.gradient_blur.is_none()
                    && fx.backdrop_radius() > 0.
                    && !scene.float_compositing
                    && n.export_backdrop_right == Some(right)
                    && edge > right - 0.5
                    && edge < right
                    && edge > f64::from(inputs[0].rect.x)
                    && edge < f64::from(inputs[0].rect.right());
                let storage = if trailing {
                    Rect {
                        w: capture.w + 2,
                        ..capture
                    }
                } else {
                    capture
                };
                let mut background = self.frame.acquire(storage)?;
                let mut u = parameters(storage, inputs);
                u[16] = 26.;
                if cropped {
                    u[0] = b[0] as f32;
                    u[1] = b[1] as f32;
                }
                if n.capture_replay.is_none() {
                    Self::backdrop_capture_uniforms(n, false, &mut u);
                    self.frame.draw(background, u, inputs, false, None)?;
                    if trailing {
                        for (i, origin) in [edge - 0.5 - f64::from(capture.w), b[0] - 2.]
                            .into_iter()
                            .enumerate()
                        {
                            let col =
                                Rect::new(capture.right() + i as i32, capture.y, 1, capture.h);
                            u[0] = origin as f32;
                            self.frame.draw_region(
                                background,
                                u,
                                inputs,
                                false,
                                None,
                                Some(col),
                            )?;
                        }
                    }
                }
                // The integer Rect cannot carry a fractional origin; compensate
                // all subsequent pass parameters using the dedicated phase path.
                if n.capture_replay.is_none() {
                    background = self.backdrop_blur(background, n, fx, cropped, b)?;
                    let adjusted = self.backdrop_color_controls(background, fx)?;
                    if adjusted.id != background.id {
                        self.frame.release(&[background]);
                    }
                    background = adjusted;
                }
                for i in 0..4 {
                    let optical = if n.glass_shape.is_some() && fx.evaluated_glass().is_some() {
                        Some(self.glass(background, masks[i], n, fx, true, Some(i))?)
                    } else {
                        None
                    };
                    let filled = self.compose(
                        optical.unwrap_or(background),
                        layers[i],
                        "normal",
                        1.,
                        Some(masks[i]),
                    )?;
                    if let Some(optical) = optical {
                        self.frame.release(&[optical]);
                    }
                    self.frame.release(&[layers[i]]);
                    layers[i] = filled;
                }
                self.frame.release(&[background]);
                coverage = Some(if self.plane_fusion() && !scene.float_compositing {
                    match Self::plane_set(&masks) {
                        Some(planes) => self.frame.copy_planes(planes, n.rect)?.to_vec(),
                        None => masks
                            .iter()
                            .map(|m| self.copy(*m, n.rect))
                            .collect::<Result<Vec<_>, _>>()?,
                    }
                } else {
                    masks
                        .iter()
                        .map(|m| self.copy(*m, n.rect))
                        .collect::<Result<Vec<_>, _>>()?
                });
            }
            let mut visible_fills = n.fills.iter().filter(|paint| paint.visible).peekable();
            let fused_fills = self.plane_fusion()
                && !scene.float_compositing
                && visible_fills.peek().is_some()
                && n.fills
                    .iter()
                    .filter(|paint| paint.visible)
                    .all(|paint| paint.blend == "normal" && paint.constant_color().is_some())
                && Self::plane_set(&layers).is_some()
                && Self::plane_set(&masks).is_some();
            if fused_fills {
                // The same paints, in the same order, on all four planes: each
                // plane's chain is independent, so a single MRT draw per paint
                // reproduces every per-plane sequence byte for byte.
                let mut planes = Self::plane_set(&layers).unwrap();
                let mask_planes = Self::plane_set(&masks).unwrap();
                for paint in visible_fills {
                    let Some(next) = self.paint_over_planes(paint, &mask_planes, planes)? else {
                        return Err("Fused paint lost its constant colour".into());
                    };
                    self.frame.release(&planes);
                    planes = next;
                }
                layers = planes.to_vec();
            } else {
                for i in 0..4 {
                    for paint in &n.fills {
                        if !paint.visible {
                            continue;
                        }
                        layers[i] = self.paint_over(n, paint, masks[i], layers[i], i)?;
                    }
                }
            }
            let tint_depth = self.inherited_tints.len();
            let inherited_tints = self.inherited_tints.clone();
            let has_children = !n.children.is_empty();
            let own_tints: &'c [GpuPaint] = if !n.tints.is_empty() {
                &n.tints
            } else if let Some(tint) = &n.tint {
                std::slice::from_ref(tint)
            } else {
                &[]
            };
            if has_children {
                self.inherited_tints.extend(own_tints.iter());
                if !inherited_tints.is_empty() {
                    let mut shared = HashMap::new();
                    for layer in &mut layers {
                        let old = *layer;
                        let next = if let Some(cached) = shared.get(&old.id) {
                            *cached
                        } else {
                            let out = self.apply_tint_list(old, inherited_tints.iter().copied())?;
                            shared.insert(old.id, out);
                            out
                        };
                        *layer = next;
                    }
                }
            }
            if let Some(mask_id) = mask_id {
                let empties = if self.plane_fusion() && !scene.float_compositing {
                    self.frame.empty_planes(n.rect)?.to_vec()
                } else {
                    (0..4)
                        .map(|_| self.frame.empty(n.rect))
                        .collect::<Result<Vec<_>, _>>()?
                };
                let mut mask_targets =
                    self.draw_list(std::slice::from_ref(mask_id), empties, None, depth + 1)?;
                if self
                    .scene
                    .nodes
                    .get(mask_id)
                    .is_some_and(|n| n.mask_type.as_deref() == Some("luminance"))
                {
                    for target in &mut mask_targets {
                        let next = self.frame.run(30., target.rect, &[*target], |_| {})?;
                        self.frame.release(&[*target]);
                        *target = next;
                    }
                }
                let content =
                    if self.plane_fusion() && !scene.float_compositing && layers.len() == 4 {
                        if n.passthrough {
                            match Self::plane_set(&layers) {
                                Some(planes) => self.frame.copy_planes(planes, n.rect)?.to_vec(),
                                None => layers
                                    .iter()
                                    .map(|s| self.copy(*s, n.rect))
                                    .collect::<Result<Vec<_>, _>>()?,
                            }
                        } else {
                            self.frame.empty_planes(n.rect)?.to_vec()
                        }
                    } else {
                        layers
                            .iter()
                            .map(|s| {
                                if n.passthrough {
                                    self.copy(*s, n.rect)
                                } else {
                                    self.frame.empty(n.rect)
                                }
                            })
                            .collect::<Result<Vec<_>, _>>()?
                    };
                let children: Vec<_> = n
                    .children
                    .iter()
                    .filter(|id| *id != mask_id)
                    .cloned()
                    .collect();
                let content =
                    self.draw_list(&children, content, n.clip.then_some(&masks[..]), depth + 1)?;
                let fused_combine = self.plane_fusion()
                    && !scene.float_compositing
                    && Self::plane_set(&content).is_some()
                    && Self::plane_set(&layers).is_some()
                    && Self::plane_set(&mask_targets).is_some();
                if fused_combine {
                    let content_planes = Self::plane_set(&content).unwrap();
                    let mask_planes = Self::plane_set(&mask_targets).unwrap();
                    let current = Self::plane_set(&layers).unwrap();
                    let combined = if n.passthrough {
                        self.interpolate_planes(content_planes, current, 1., Some(mask_planes))?
                    } else {
                        self.compose_planes(
                            content_planes,
                            current,
                            "normal",
                            1.,
                            Some(mask_planes),
                        )?
                    };
                    for i in 0..4 {
                        if combined[i].id != current[i].id {
                            self.frame.release(&[current[i]]);
                        }
                    }
                    layers = combined.to_vec();
                } else {
                    for i in 0..4 {
                        let combined = if n.passthrough {
                            self.interpolate(content[i], layers[i], 1., Some(mask_targets[i]))?
                        } else {
                            self.compose(
                                content[i],
                                layers[i],
                                "normal",
                                1.,
                                Some(mask_targets[i]),
                            )?
                        };
                        if combined.id != layers[i].id {
                            self.frame.release(&[layers[i]]);
                        }
                        layers[i] = combined;
                    }
                }
                self.frame.release(&content);
                self.frame.release(&mask_targets);
            } else {
                layers =
                    self.draw_list(&n.children, layers, n.clip.then_some(&masks[..]), depth + 1)?;
            }
            for i in 0..4 {
                for stroke in &n.strokes {
                    let raw = self.mask(&stroke.path, i)?;
                    let mask = if stroke.align != "center" {
                        self.combine(raw, masks[i], n.rect, stroke.align == "outside")?
                    } else {
                        raw
                    };
                    layers[i] = self.paint_over(n, &stroke.paint, mask, layers[i], i)?;
                    if mask.id != raw.id {
                        self.frame.release(&[mask]);
                    }
                }
            }
            if !has_children && (!inherited_tints.is_empty() || !own_tints.is_empty()) {
                let mut shared = HashMap::new();
                for layer in &mut layers {
                    let old = *layer;
                    let next = if let Some(cached) = shared.get(&old.id) {
                        *cached
                    } else {
                        let tinted = self.apply_tint_list(old, inherited_tints.iter().copied())?;
                        let out = self.apply_tint_list(tinted, own_tints)?;
                        shared.insert(old.id, out);
                        out
                    };
                    *layer = next;
                }
            }
            self.inherited_tints.truncate(tint_depth);
            let (layers, under_shadows) = self.effects(n, layers, &mut coverage)?;
            for (shadow_planes, shadow_blend) in under_shadows.into_iter().rev() {
                for i in 0..4 {
                    let old = targets[i];
                    let mask = clip.map(|c| c[i]);
                    targets[i] = if shadow_blend == "normal" && n.opacity < 1. {
                        self.replace_region(29., shadow_planes[i], old, n.opacity, mask)?
                    } else {
                        self.merge(shadow_planes[i], old, &shadow_blend, n.opacity, mask)?
                    };
                    if targets[i].id != old.id {
                        self.frame.release(&[old]);
                    }
                }
                self.frame.release(&shadow_planes);
            }
            let fused_merge = self.plane_fusion()
                && !scene.float_compositing
                && coverage.is_none()
                && Self::plane_set(&targets).is_some()
                && Self::plane_set(&layers).is_some()
                && clip.is_none_or(|c| Self::plane_set(c).is_some());
            let merged = if fused_merge {
                let current = Self::plane_set(&targets).unwrap();
                let source = Self::plane_set(&layers).unwrap();
                let clip_planes = clip.and_then(Self::plane_set);
                if n.passthrough {
                    Some(self.interpolate_planes(source, current, n.opacity, clip_planes)?)
                } else if n.blend == "normal" && n.opacity < 1. {
                    Some(self.replace_region_planes(
                        29.,
                        source,
                        current,
                        n.opacity,
                        clip_planes,
                    )?)
                } else {
                    self.merge_planes(source, current, &n.blend, n.opacity, clip_planes)?
                }
            } else {
                None
            };
            if let Some(next) = merged {
                for i in 0..4 {
                    if next[i].id != targets[i].id {
                        self.frame.release(&[targets[i]]);
                    }
                }
                targets = next.to_vec();
            } else {
                for i in 0..4 {
                    let old = targets[i];
                    let mask = clip.map(|c| c[i]);
                    targets[i] = if n.passthrough {
                        self.interpolate(layers[i], old, n.opacity, mask)?
                    } else if let Some(coverage) = &coverage {
                        self.replace_backdrop(layers[i], old, n, mask, coverage[i])?
                    } else if n.blend == "normal" && n.opacity < 1. {
                        self.replace_region(29., layers[i], old, n.opacity, mask)?
                    } else {
                        self.merge(layers[i], old, &n.blend, n.opacity, mask)?
                    };
                    if targets[i].id != old.id {
                        self.frame.release(&[old]);
                    }
                }
            }
            self.frame.release(&layers);
            if let Some(coverage) = coverage {
                self.frame.release(&coverage);
            }
        }
        if let Some((_, planes)) = optical_prefix {
            self.frame.release(&planes);
        }
        Ok(targets)
    }
    fn spatial_blur(
        &mut self,
        input: Surface,
        n: &GpuNode,
        fx: &Effect,
        is_mask: bool,
    ) -> Result<Surface, String> {
        if let Some(z) = fx.zoom_blur {
            if z.is_identity() {
                return Ok(input);
            }
            let r = input.rect;
            let key = [
                n.matrix.0[0],
                n.matrix.0[1],
                n.matrix.0[2],
                n.matrix.0[3],
                n.matrix.0[4],
                n.matrix.0[5],
                n.size[0],
                n.size[1],
                f64::from(r.x),
                f64::from(r.y),
                f64::from(r.w),
                f64::from(r.h),
                z.amount,
                z.center[0],
                z.center[1],
                f64::from(n.sketch_zoom_sampling),
            ]
            .map(f64::to_bits);
            if !self.zoom_kernels.contains_key(&key) {
                let data = futureox_design_kernel::zoom_blur::coordinates_sampled(
                    z,
                    n.matrix,
                    n.size,
                    r,
                    n.sketch_zoom_sampling,
                )?;
                let surface = self
                    .frame
                    .upload_parameters(Rect::new(0, 0, 256, (data.len() / 1024) as u32), &data)?;
                self.zoom_kernels.insert(key, surface);
            }
            return self
                .frame
                .run(62., input.rect, &[input, self.zoom_kernels[&key]], |_| {});
        }
        if fx.radius == 0. {
            return Ok(input);
        }
        if fx.kind == "gaussian-blur" {
            if let Some(plan) = n
                .sketch_layer_gaussian
                .as_ref()
                .filter(|plan| !is_mask || !plan.reads_bitmap())
            {
                return self.sketch_layer_gaussian(input, n, plan);
            }
            let scale = n.matrix.max_scale();
            let sigma = fx.radius * scale;
            if fx
                .gradient_blur
                .as_ref()
                .is_some_and(|g| g.sketch.is_some())
            {
                return self.sketch_blur_ramp(input, n, fx, sigma, false, [0., 0.]);
            }
            if let Some(reach) = futureox_design_kernel::effects::small_gaussian_reach(sigma) {
                let key = BlurKernelKey::SmallGaussian(sigma.to_bits());
                if !self.blur_kernels.contains_key(&key) {
                    let bytes = futureox_design_kernel::effects::small_gaussian_kernel(
                        sigma,
                        self.frame.byte_targets(),
                    )
                    .expect("admitted Gaussian kernel");
                    let kernel = self
                        .frame
                        .upload(Rect::new(0, 0, (bytes.len() / 4) as u32, 1), &bytes)?;
                    self.blur_kernels.insert(key, kernel);
                }
                let kernel = self.blur_kernels[&key];
                let h = self.frame.run(22., input.rect, &[input, kernel], |u| {
                    u[36..40].copy_from_slice(&[reach as f32, 0., 0., 1.]);
                })?;
                let result = self.frame.run(22., input.rect, &[h, kernel], |u| {
                    u[36..40].copy_from_slice(&[reach as f32, 1., 0., 1.]);
                });
                self.frame.release(&[h]);
                return result;
            }
            return self.blur_mode(input, 2. * fx.radius * scale, false, true);
        }
        if let Some(clip) = n.sketch_motion_output {
            let plan = futureox_design_kernel::spatial_blur::SketchMotion::new(
                fx.radius,
                fx.motion_angle,
                n.matrix,
            )?;
            let mut current = input;
            for uniforms in plan.uniforms() {
                let next = self.frame.run(61., input.rect, &[current], |u| {
                    u[36..56].copy_from_slice(&uniforms);
                    u[56..60].copy_from_slice(&[
                        clip.x as f32,
                        clip.y as f32,
                        clip.right() as f32,
                        clip.bottom() as f32,
                    ]);
                });
                if current.id != input.id {
                    self.frame.release(&[current]);
                }
                current = next?;
            }
            return Ok(current);
        }
        if futureox_design_kernel::spatial_blur::motion_sigma(fx.radius, fx.motion_angle, n.matrix)?
            > futureox_design_kernel::spatial_blur::MAX_SIGMA
        {
            let plan = futureox_design_kernel::spatial_blur::CascadeMotion::new(
                fx.radius,
                fx.motion_angle,
                n.matrix,
            )?;
            let mut current = input;
            for uniforms in plan.uniforms() {
                let next = self.frame.run(61., input.rect, &[current], |u| {
                    u[36..56].copy_from_slice(&uniforms);
                });
                if current.id != input.id {
                    self.frame.release(&[current]);
                }
                current = next?;
            }
            return Ok(current);
        }
        let key = [
            fx.radius.to_bits(),
            fx.motion_angle.to_bits(),
            n.matrix.0[0].to_bits(),
            n.matrix.0[1].to_bits(),
            n.matrix.0[2].to_bits(),
            n.matrix.0[3].to_bits(),
        ];
        if !self.motion_kernels.contains_key(&key) {
            let data = futureox_design_kernel::spatial_blur::MotionKernel::new(
                fx.radius,
                fx.motion_angle,
                n.matrix,
            )?
            .encoded();
            let surface = self
                .frame
                .upload_parameters(Rect::new(0, 0, 256, (data.len() / 1024) as u32), &data)?;
            self.motion_kernels.insert(key, surface);
        }
        self.frame
            .run(61., input.rect, &[input, self.motion_kernels[&key]], |_| {})
    }

    fn sketch_layer_gaussian(
        &mut self,
        input: Surface,
        n: &GpuNode,
        plan: &SketchLayerGaussian,
    ) -> Result<Surface, String> {
        let bands = plan.gpu_bands(input.rect);
        if bands.is_empty() {
            return self.frame.run(12., input.rect, &[], |_| {});
        }
        let (capture, bitmap_size, origin, step) = if plan.reads_bitmap() {
            let uri = n
                .fills
                .iter()
                .find_map(|paint| paint.image.as_deref())
                .ok_or("Missing Gaussian source bitmap")?;
            let asset = *self
                .images
                .get(uri)
                .ok_or("Missing Gaussian source texture")?;
            let size = self
                .image_dims
                .get(uri)
                .copied()
                .ok_or("Missing Gaussian source dimensions")?;
            (
                asset,
                Some(size),
                self.image_slots.get(uri).copied().unwrap_or([0; 2]),
                [1; 2],
            )
        } else {
            (input, None, plan.capture_origin(), plan.capture_step())
        };
        let key = BlurKernelKey::SketchGaussian(
            plan.output.w,
            plan.output.h,
            plan.sampling_scale(),
            plan.tap_count,
            plan.phase_bits(),
            plan.rotation_bits(),
            bitmap_size,
        );
        if !self.blur_kernels.contains_key(&key) {
            let rect = Rect::new(
                0,
                0,
                plan.parameter_width() as u32,
                plan.parameter_rows() as u32,
            );
            let coefficients = self
                .frame
                .upload_parameters(rect, &plan.parameters(bitmap_size)?)?;
            self.blur_kernels.insert(key, coefficients);
        }
        let coefficients = self.blur_kernels[&key];
        let [x, y] = origin;
        let [step_x, step_y] = step;
        let horizontal_first = plan.downsample();
        let configure_projection = |u: &mut [f32; 256], axis: bool| {
            let output = plan.projection_bounds();
            u[36..39].copy_from_slice(&[3., f32::from(axis), f32::from(horizontal_first)]);
            u[40..42].copy_from_slice(&plan.mirrored.map(f32::from));
            u[44..48].copy_from_slice(&[
                output.x as f32,
                output.bottom() as f32,
                output.w as f32,
                output.h as f32,
            ]);
        };
        let shifted = plan.shift_after_shrink();
        let rotates = plan.rotates();
        let [rotation_width, rotation_height] = plan.rotation_source_size();
        let [x_taps, y_taps] = plan.translation_taps();
        let final_pass = |u: &mut [f32; 256]| {
            if rotates {
                let rect = plan.output;
                u[36] = 5.;
                u[40..44].copy_from_slice(&[
                    rect.x as f32,
                    rect.y as f32,
                    rect.w as f32,
                    rect.h as f32,
                ]);
                u[44..47].copy_from_slice(&[
                    rotation_width as f32,
                    rotation_height as f32,
                    f32::from(!horizontal_first),
                ]);
            } else if shifted {
                u[36] = 4.;
                u[40..43].copy_from_slice(&x_taps.map(|v| v as f32));
                u[44..47].copy_from_slice(&y_taps.map(|v| v as f32));
            } else {
                configure_projection(u, horizontal_first);
            }
        };
        let mut target = if bands.len() > 1 {
            Some(self.frame.run(12., input.rect, &[], |_| {})?)
        } else {
            None
        };
        for [band, work, projection, unshifted] in bands {
            let mut current = self.frame.run(
                SKETCH_LAYER_GAUSSIAN_MODE,
                work,
                &[capture, coefficients],
                |u| {
                    u[36] = if rotates { 6. } else { 0. };
                    u[44..48].copy_from_slice(&[x as f32, y as f32, step_x as f32, step_y as f32]);
                },
            )?;
            for stage in [1., 2., 1., 2., 1., 2.] {
                let next = self
                    .frame
                    .run(SKETCH_LAYER_GAUSSIAN_MODE, work, &[current], |u| {
                        u[36..38].copy_from_slice(&[stage, plan.tap_count as f32]);
                    });
                self.frame.release(&[current]);
                current = next?;
            }
            if !rotates || horizontal_first {
                let projected = self.frame.run(
                    SKETCH_LAYER_GAUSSIAN_MODE,
                    projection,
                    &[current, coefficients],
                    |u| {
                        configure_projection(u, !horizontal_first);
                    },
                );
                self.frame.release(&[current]);
                current = projected?;
            }
            if shifted || rotates && horizontal_first {
                let next = self.frame.run(
                    SKETCH_LAYER_GAUSSIAN_MODE,
                    unshifted,
                    &[current, coefficients],
                    |u| {
                        configure_projection(u, true);
                    },
                );
                self.frame.release(&[current]);
                current = next?;
            }
            let inputs = [current, coefficients];
            let result = if let Some(target) = target {
                let mut u = parameters(target.rect, &inputs);
                u[16] = SKETCH_LAYER_GAUSSIAN_MODE;
                final_pass(&mut u);
                self.frame
                    .draw_region(target, u, &inputs, false, None, Some(band))
                    .map(|()| target)
            } else {
                self.frame
                    .run(SKETCH_LAYER_GAUSSIAN_MODE, input.rect, &inputs, final_pass)
            };
            self.frame.release(&[current]);
            target = Some(result?);
        }
        target.ok_or_else(|| "Missing Sketch Gaussian output".to_owned())
    }
    fn upload_kernel_packet(&mut self, bytes: &[u8]) -> Result<Surface, String> {
        if bytes.is_empty() || !bytes.len().is_multiple_of(4) {
            return Err("Invalid rational filter kernel byte length".into());
        }
        let texels = (bytes.len() / 4) as u32;
        if texels <= 2048 {
            return self.frame.upload(Rect::new(0, 0, texels, 1), bytes);
        }
        let width = 256u32;
        let rows = texels.div_ceil(width);
        let mut padded = Vec::with_capacity((width * rows * 4) as usize);
        padded.extend_from_slice(bytes);
        padded.resize((width * rows * 4) as usize, 0);
        self.frame.upload(Rect::new(0, 0, width, rows), &padded)
    }
    fn blur(&mut self, input: Surface, radius: f64, clamp_edges: bool) -> Result<Surface, String> {
        self.blur_mode(input, radius, clamp_edges, false)
    }
    fn blur_mode(
        &mut self,
        input: Surface,
        radius: f64,
        clamp_edges: bool,
        gaussian: bool,
    ) -> Result<Surface, String> {
        if radius <= 0. {
            return Ok(input);
        }
        if radius > 512. && !gaussian {
            return Err("Native blur radius exceeds 512 pixels".into());
        }
        if gaussian || !self.scene.integrated_blur {
            let mut current = input;
            for r in futureox_design_kernel::effects::gaussian_box_radii(radius / 2.)? {
                if r == 0 {
                    continue;
                }
                // The byte compute shader derives its integer denominator from r.
                // Float targets bind both the exact rational packet (sourceB) and
                // its register-resident CQ48 interval certificate (sourceC).
                let (kernel, certified) = if gaussian && self.frame.byte_targets() {
                    (None, None)
                } else {
                    let key = BlurKernelKey::Box(r);
                    let need_certified = !self.frame.byte_targets()
                        && !self.certified_blur_kernels.contains_key(&key);
                    if !self.blur_kernels.contains_key(&key) || need_certified {
                        let rational =
                            futureox_design_kernel::rational_filter::RationalKernel::uniform_box(
                                r,
                            )?;
                        if !self.blur_kernels.contains_key(&key) {
                            let surface = self.upload_kernel_packet(&rational.encoded())?;
                            self.blur_kernels.insert(key, surface);
                        }
                        if need_certified {
                            let surface =
                                self.upload_kernel_packet(&rational.certified_encoded())?;
                            self.certified_blur_kernels.insert(key, surface);
                        }
                    }
                    (
                        Some(self.blur_kernels[&key]),
                        (!self.frame.byte_targets()).then(|| self.certified_blur_kernels[&key]),
                    )
                };
                for axis in [0., 1.] {
                    let next = if let Some(kernel) = kernel {
                        let mut pass_inputs = [current, kernel, current];
                        let len = if let Some(cert) = certified {
                            pass_inputs[2] = cert;
                            3
                        } else {
                            2
                        };
                        self.frame.run(22., input.rect, &pass_inputs[..len], |u| {
                            u[36..40].copy_from_slice(&[
                                r as f32,
                                axis,
                                f32::from(gaussian && clamp_edges),
                                if gaussian { 2. } else { 1. },
                            ]);
                        })?
                    } else {
                        self.frame.slide_uniform_box(
                            current,
                            input.rect,
                            r as f32,
                            axis,
                            clamp_edges,
                        )?
                    };
                    if current.id != input.id {
                        self.frame.release(&[current]);
                    }
                    current = next;
                }
            }
            return Ok(current);
        }
        let managed = self.scene.float_compositing;
        let radius = if managed {
            radius
        } else {
            f64::from(radius as f32)
        };
        let (kernel, certified) = if managed || radius.fract() != 0. {
            let key = BlurKernelKey::Tent(radius.to_bits());
            let need_certified = managed && !self.certified_blur_kernels.contains_key(&key);
            if !self.blur_kernels.contains_key(&key) || need_certified {
                if managed {
                    let rational =
                        futureox_design_kernel::rational_filter::RationalKernel::tent(radius)?;
                    if !self.blur_kernels.contains_key(&key) {
                        let surface = self.upload_kernel_packet(&rational.encoded())?;
                        self.blur_kernels.insert(key, surface);
                    }
                    if need_certified {
                        let surface = self.upload_kernel_packet(&rational.certified_encoded())?;
                        self.certified_blur_kernels.insert(key, surface);
                    }
                } else {
                    let bytes: Vec<u8> =
                        futureox_design_kernel::effects::quantized_tent_kernel(radius)?
                            .into_iter()
                            .flat_map(u32::to_le_bytes)
                            .collect();
                    let surface = self.upload_kernel_packet(&bytes)?;
                    self.blur_kernels.insert(key, surface);
                }
            }
            (
                Some(self.blur_kernels[&key]),
                managed.then(|| self.certified_blur_kernels[&key]),
            )
        } else {
            (None, None)
        };
        let mut inputs = vec![input];
        inputs.extend(kernel);
        inputs.extend(certified);
        let h = self.frame.run(22., input.rect, &inputs, |u| {
            u[36..40].copy_from_slice(&[
                radius as f32,
                0.,
                f32::from(clamp_edges),
                f32::from(kernel.is_some()),
            ])
        })?;
        inputs[0] = h;
        let v = self.frame.run(22., input.rect, &inputs, |u| {
            u[36..40].copy_from_slice(&[
                radius as f32,
                1.,
                f32::from(clamp_edges),
                f32::from(kernel.is_some()),
            ])
        })?;
        self.frame.release(&[h]);
        Ok(v)
    }
    fn sketch_blur_ramp(
        &mut self,
        input: Surface,
        node: &GpuNode,
        effect: &Effect,
        sigma: f64,
        clamp_edges: bool,
        origin: [f64; 2],
    ) -> Result<Surface, String> {
        self.sketch_blur_ramp_with_matrix(
            input,
            node,
            node.matrix,
            effect,
            sigma,
            clamp_edges,
            origin,
        )
    }

    fn sketch_blur_ramp_with_matrix(
        &mut self,
        input: Surface,
        node: &GpuNode,
        matrix: futureox_design_kernel::math::Transform,
        effect: &Effect,
        sigma: f64,
        clamp_edges: bool,
        origin: [f64; 2],
    ) -> Result<Surface, String> {
        if !(0. ..=512.).contains(&sigma) {
            return Err("Sketch progressive blur sigma must be in [0,512]".into());
        }
        if sigma == 0. || input.rect.empty() {
            return Ok(input);
        }
        let ramp = effect
            .gradient_blur
            .as_ref()
            .ok_or("Missing Sketch blur ramp")?;
        let field = futureox_design_kernel::sketch_progressive_blur::uniforms(
            ramp,
            matrix,
            input.rect.expand(1),
        )?;
        let boxes = futureox_design_kernel::sketch_progressive_blur::scheduled_boxes(ramp, sigma);
        let axis_aligned_backdrop = clamp_edges && matrix.0[1] == 0. && matrix.0[2] == 0.;
        let preserves_sharp = axis_aligned_backdrop
            || !clamp_edges
                && node.sharp_linear_layer
                && futureox_design_kernel::sketch_progressive_blur::layer_edges_on_pixels(
                    node.size, matrix,
                );
        if let Some((levels, _)) =
            futureox_design_kernel::sketch_shadow_optics::gpu_radial_plate_schedule(
                &field,
                sigma as f32,
                clamp_edges,
                preserves_sharp,
            )
        {
            let mut accum = input;
            let mut prev_sigma = 0f32;
            for &level in levels.iter().skip(1) {
                let kernel = futureox_design_kernel::sketch_progressive_blur::plate_filter(
                    level,
                    clamp_edges,
                );
                let weights = &kernel[2..];
                let axes = if weights.is_empty() {
                    2 * kernel[1] as usize
                } else {
                    2
                };
                let mut current = input;
                for pass in 0..axes {
                    let next = self.frame.run(64., input.rect, &[current], |u| {
                        u[36..44].copy_from_slice(&[0., 0., 0., 1., 0., 0., 0., 1.]);
                        u[44..50].copy_from_slice(&[
                            kernel[0],
                            (pass % 2) as f32,
                            f32::from(clamp_edges),
                            0.,
                            0.,
                            0.,
                        ]);
                        if weights.is_empty() {
                            u[51] = ((pass / 2) % 4) as f32;
                            u[64..66].copy_from_slice(&[0., 1.]);
                        } else {
                            u[49] = 4.;
                            u[52] = weights[0];
                            u[53] = (weights.len() - 1) as f32;
                            // u[240..] contains the frame flags. These two
                            // ranges carry all 192 positive taps without overlap.
                            let head = (weights.len() - 1).min(8);
                            u[36..36 + head].copy_from_slice(&weights[1..1 + head]);
                            u[56..55 + weights.len() - head].copy_from_slice(&weights[1 + head..]);
                        }
                    });
                    if current.id != input.id {
                        self.frame.release(&[current]);
                    }
                    current = match next {
                        Ok(s) => s,
                        Err(e) => {
                            self.release_except([accum], &[input]);
                            return Err(e);
                        }
                    };
                }
                let blended = self.frame.run(64., input.rect, &[accum, current], |u| {
                    u[36..44].copy_from_slice(&field[..8]);
                    u[44..50].copy_from_slice(&[
                        sigma as f32,
                        0.,
                        f32::from(clamp_edges),
                        origin[0] as f32,
                        origin[1] as f32,
                        2.,
                    ]);
                    u[52..54].copy_from_slice(&[prev_sigma, level]);
                    u[64..64 + field.len() - 8].copy_from_slice(&field[8..]);
                });
                self.release_except([accum, current], &[input]);
                accum = blended?;
                prev_sigma = level;
            }
            return Ok(accum);
        }
        let mut current = input;
        for pass in 0..2 * boxes {
            let blend_sharp = preserves_sharp && pass + 1 == 2 * boxes;
            let sources = [current, input];
            let next = self.frame.run(
                64.,
                input.rect,
                &sources[..1 + usize::from(blend_sharp)],
                |u| {
                    u[36..44].copy_from_slice(&field[..8]);
                    u[44..50].copy_from_slice(&[
                        sigma as f32,
                        (pass % 2) as f32,
                        f32::from(clamp_edges),
                        origin[0] as f32,
                        origin[1] as f32,
                        f32::from(blend_sharp),
                    ]);
                    // u(12).w is the box pair. u(12).z stays free for the compute
                    // line halo, which overwrites that slot before dispatch.
                    u[51] = (pass / 2) as f32;
                    u[64..64 + field.len() - 8].copy_from_slice(&field[8..]);
                },
            );
            if current.id != input.id {
                self.frame.release(&[current]);
            }
            current = next?;
        }
        Ok(current)
    }
    fn float_backdrop_endpoints(
        &mut self,
        input: Surface,
        matrix: futureox_design_kernel::math::Transform,
        gradient: &futureox_design_kernel::scene::GradientBlurParameters,
        radii: [f64; 2],
        origin: [f64; 2],
        cropped: bool,
    ) -> Result<Surface, String> {
        let start = self.blur(input, radii[0], cropped)?;
        if radii[0] == radii[1] {
            return Ok(start);
        }
        let end = self.blur(input, radii[1], cropped)?;
        let inverse = matrix.inverse_composed(input.rect)?;
        let field = futureox_design_kernel::gradient_blur::CompositeField::new(&inverse, gradient);
        let result = self.frame.run(46., input.rect, &[start, end], |u| {
            u[36..39].copy_from_slice(&[field.a, field.b, field.c]);
            u[44..47].copy_from_slice(&[1., origin[0] as f32, origin[1] as f32]);
        })?;
        if start.id != input.id {
            self.frame.release(&[start]);
        }
        if end.id != input.id && end.id != start.id {
            self.frame.release(&[end]);
        }
        Ok(result)
    }

    /// Byte progressive background blur on the same WebGPU tent as the browser.
    /// A cropped capture's integer rect cannot hold a fractional origin. Both
    /// the radius field and the texel origin use that origin, so the sample
    /// stays at origin + i + 0.5 and texel i is unchanged.
    fn progressive_tent(
        &mut self,
        input: Surface,
        n: &GpuNode,
        gradient: &futureox_design_kernel::scene::GradientBlurParameters,
        radii: [f64; 2],
        cropped: bool,
        origin: [f64; 4],
    ) -> Result<Surface, String> {
        if !(0. ..=512.).contains(&radii[0]) || !(0. ..=512.).contains(&radii[1]) {
            return Err("Progressive background blur radius must be in [0, 512]".into());
        }
        let inverse = n.matrix.inverse_composed(input.rect)?;
        let field = futureox_design_kernel::gradient_blur::CompositeField::new(&inverse, gradient);
        let axes = if field.b.abs() > field.a.abs() {
            [1., 0.]
        } else {
            [0., 1.]
        };
        let mut current = input;
        for axis in axes {
            let next = self.frame.run(65., current.rect, &[current], |u| {
                if cropped {
                    u[0] = origin[0] as f32;
                    u[1] = origin[1] as f32;
                    u[4] = origin[0] as f32;
                    u[5] = origin[1] as f32;
                }
                u[36] = field.a;
                u[37] = field.b;
                u[38] = field.c;
                u[40] = radii[0] as f32;
                u[41] = radii[1] as f32;
                u[44] = axis;
                u[45] = f32::from(cropped);
            })?;
            if current.id != input.id {
                self.frame.release(&[current]);
            }
            current = next;
        }
        Ok(current)
    }

    fn progressive_gaussian(
        &mut self,
        input: Surface,
        matrix: futureox_design_kernel::math::Transform,
        gradient: &futureox_design_kernel::scene::GradientBlurParameters,
        radii: [f64; 2],
        origin: [f64; 2],
    ) -> Result<Surface, String> {
        let start_sigma = radii[0] * 0.5;
        let end_sigma = radii[1] * 0.5;
        if !(0. ..=512.).contains(&start_sigma) || !(0. ..=512.).contains(&end_sigma) {
            return Err("Progressive background blur sigma must be in [0, 512]".into());
        }
        let inverse = matrix.inverse_composed(input.rect)?;
        let field = futureox_design_kernel::gradient_blur::CompositeField::new(&inverse, gradient);
        if start_sigma == end_sigma || (field.a == 0. && field.b == 0.) {
            return self.blur(input, radii[0], false);
        }
        let split = |value: f64| -> (f32, f32) {
            let hi = value as f32;
            (hi, (value - f64::from(hi)) as f32)
        };
        let m = matrix.0;
        let (p0_hi_x, p0_lo_x) =
            split(m[0] * gradient.start[0] + m[2] * gradient.start[1] + m[4] - origin[0]);
        let (p0_hi_y, p0_lo_y) =
            split(m[1] * gradient.start[0] + m[3] * gradient.start[1] + m[5] - origin[1]);
        let (p1_hi_x, p1_lo_x) =
            split(m[0] * gradient.end[0] + m[2] * gradient.end[1] + m[4] - origin[0]);
        let (p1_hi_y, p1_lo_y) =
            split(m[1] * gradient.end[0] + m[3] * gradient.end[1] + m[5] - origin[1]);
        let axes = if field.b.abs() > field.a.abs() {
            [1., 0.]
        } else {
            [0., 1.]
        };
        let mut current = input;
        for axis in axes {
            let next = self.frame.run(66., current.rect, &[current], |u| {
                u[36..40].copy_from_slice(&[
                    field.a,
                    field.b,
                    start_sigma as f32,
                    end_sigma as f32,
                ]);
                u[40..44].copy_from_slice(&[p0_hi_x, p0_hi_y, p0_lo_x, p0_lo_y]);
                u[44..48].copy_from_slice(&[axis, p1_hi_x, p1_hi_y, 0.]);
                u[48..50].copy_from_slice(&[p1_lo_x, p1_lo_y]);
            })?;
            if current.id != input.id {
                self.frame.release(&[current]);
            }
            current = next;
        }
        Ok(current)
    }

    fn progressive_layer_blur(
        &mut self,
        input: Surface,
        n: &GpuNode,
        fx: &Effect,
        sc: f64,
    ) -> Result<Surface, String> {
        let gradient = fx.gradient_blur.as_ref().expect("progressive layer blur");
        let r0 = fx.radius * gradient.start_count * sc;
        let r1 = fx.radius * gradient.end_count * sc;
        if self.scene.float_compositing
            && !self.scene.integrated_blur
            && self.scene.color_management.is_none()
        {
            self.progressive_gaussian(input, n.matrix, gradient, [r0, r1], [0., 0.])
        } else if self.scene.float_compositing {
            self.float_backdrop_endpoints(input, n.matrix, gradient, [r0, r1], [0., 0.], false)
        } else {
            self.progressive_tent(input, n, gradient, [r0, r1], false, [0., 0., 0., 0.])
        }
    }

    fn backdrop_blur(
        &mut self,
        input: Surface,
        n: &GpuNode,
        fx: &Effect,
        cropped: bool,
        b: [f64; 4],
    ) -> Result<Surface, String> {
        let sharp = input;
        let origin = if cropped {
            [
                b[0] - f64::from(sharp.rect.x),
                b[1] - f64::from(sharp.rect.y),
            ]
        } else {
            [0., 0.]
        };
        let sketch_ramp = fx
            .gradient_blur
            .as_ref()
            .is_some_and(|g| g.sketch.is_some());
        let two_end = fx.kind == "background-blur" && fx.gradient_blur.is_some() && !sketch_ramp;
        let blurred = if sketch_ramp {
            self.sketch_blur_ramp(
                sharp,
                n,
                fx,
                fx.sketch_backdrop_sigma(n.matrix.max_scale()),
                true,
                origin,
            )?
        } else if two_end {
            let gradient = fx.gradient_blur.as_ref().expect("two-end background blur");
            let factor = n.matrix.max_scale();
            let r0 = fx.radius * gradient.start_count * factor;
            let r1 = fx.radius * gradient.end_count * factor;
            if self.scene.float_compositing
                && !self.scene.integrated_blur
                && self.scene.color_management.is_none()
                && !cropped
            {
                self.progressive_gaussian(sharp, n.matrix, gradient, [r0, r1], origin)?
            } else if self.scene.float_compositing {
                self.float_backdrop_endpoints(sharp, n.matrix, gradient, [r0, r1], origin, cropped)?
            } else {
                self.progressive_tent(sharp, n, gradient, [r0, r1], cropped, b)?
            }
        } else if fx.sketch_backdrop {
            self.blur_mode(
                sharp,
                fx.sketch_backdrop_sigma(n.matrix.max_scale()) * 2.,
                true,
                true,
            )?
        } else {
            self.blur(sharp, fx.backdrop_radius() * n.matrix.max_scale(), cropped)?
        };
        let mut background = if !two_end && fx.gradient_blur.is_some() && !sketch_ramp {
            self.gradient_blur_at(sharp, blurred, n, fx, origin)?
        } else {
            blurred
        };
        if background.id != blurred.id && blurred.id != sharp.id {
            self.frame.release(&[blurred]);
        }
        if background.id != sharp.id {
            self.frame.release(&[sharp]);
        }
        if cropped {
            let expanded = self.frame.acquire(n.rect)?;
            let mut u = parameters(n.rect, &[background]);
            u[16] = 27.;
            u[4] = b[0] as f32;
            u[5] = b[1] as f32;
            // Guard columns are filter inputs only. Copy back exactly the
            // original capture footprint, including the original edge clamp.
            u[6] = b[2] as f32;
            self.frame.draw(expanded, u, &[background], false, None)?;
            self.frame.release(&[background]);
            background = expanded;
        } else if fx.kind == "glass" && (n.glass_shape.is_none() || fx.evaluated_glass().is_none())
        {
            let masks = (0..4)
                .map(|i| self.mask(&n.fill, i))
                .collect::<Result<Vec<_>, _>>()?;
            let geometry = self.frame.run(23., n.rect, &masks, |_| {})?;
            let mut field = self.frame.run(9., n.rect, &[geometry], |_| {})?;
            let mut step = n.rect.w.max(n.rect.h).next_power_of_two() / 2;
            while step >= 1 {
                let next = self
                    .frame
                    .run(10., n.rect, &[field], |u| u[36] = step as f32)?;
                self.frame.release(&[field]);
                field = next;
                step /= 2;
            }
            let scale = n.matrix.max_scale();
            let center = n.matrix.point(Point::new(n.size[0] * 0.5, n.size[1] * 0.5));
            let tint = glass_tint(self.scene, fx)?;
            let next = self
                .frame
                .run(11., n.rect, &[background, field, geometry], |u| {
                    u[36..40].copy_from_slice(&[
                        (fx.radius * scale * 2.).max(4.) as f32,
                        (fx.amount * scale) as f32,
                        fx.opacity as f32,
                        1.,
                    ]);
                    if fx.evaluated_glass().is_some() {
                        let values =
                            futureox_design_kernel::material::GlassMaterial::new(fx, scale)
                                .with_center([center.x, center.y])
                                .uniforms();
                        u[36..39].copy_from_slice(&values[..3]);
                        u[40..49].copy_from_slice(&values[4..13]);
                    }
                    u[60..64].copy_from_slice(&tint);
                })?;
            self.frame.release(&[background, field, geometry]);
            background = next;
        }
        Ok(background)
    }
    fn texture_parameters(
        &mut self,
        n: &GpuNode,
        fx: &futureox_design_kernel::scene::Effect,
    ) -> Result<Option<Surface>, String> {
        if fx.kind != "texture" {
            return Ok(None);
        }
        if let Some(t) = &fx.texture {
            let values = futureox_design_kernel::material::texture_field_at(
                n.rect,
                fx.texture_amount(),
                t,
                n.matrix,
                n.size.map(|v| v / 2.),
            )?;
            return self.frame.upload_parameters(n.rect, &values).map(Some);
        }
        if !self.scene.float_compositing {
            return Ok(None);
        }
        let values = futureox_design_kernel::effects::texture_sampling_grid(
            n.rect,
            fx.texture_amount(),
            n.matrix,
        )?;
        self.frame.upload_linear(n.rect, &values).map(Some)
    }
    fn morphology(&mut self, input: Surface, r: f64, dilate: bool) -> Result<Surface, String> {
        if r > 256. {
            return Err("Native spread exceeds 256 pixels".into());
        }
        let h = self.frame.run(5., input.rect, &[input], |u| {
            u[36..39].copy_from_slice(&[r as f32, 0., f32::from(dilate)])
        })?;
        let v = self.frame.run(5., input.rect, &[h], |u| {
            u[36..39].copy_from_slice(&[r as f32, 1., f32::from(dilate)])
        })?;
        self.frame.release(&[h]);
        Ok(v)
    }
    fn filtered_shadow_alpha(
        &mut self,
        input: Surface,
        n: &GpuNode,
        fx: &Effect,
        spread_path: Option<&GpuPath>,
        scale: f64,
    ) -> Result<Surface, String> {
        let cast = n.shadow_paint_alpha.filter(|_| fx.shadow_knockout);
        let silhouette = if let Some(alpha) = cast {
            self.frame.run(63., input.rect, &[input], |u| {
                u[41] = 1. / alpha;
            })?
        } else {
            input
        };
        let spread = (fx.spread * scale).abs();
        let alpha = if let Some(path) = spread_path {
            self.spread_alpha_surface(path, silhouette.rect, 4)?
        } else if spread >= 0.5 {
            let dilate = if fx.kind == "inner-shadow" {
                fx.spread < 0.
            } else {
                fx.spread > 0.
            };
            self.morphology(silhouette, spread.round(), dilate)?
        } else {
            silhouette
        };
        let blurred = self.blur_mode(alpha, fx.radius * scale, false, cast.is_some())?;
        self.release_except([silhouette, alpha], &[input, blurred]);
        Ok(blurred)
    }
    fn release_except(
        &mut self,
        surfaces: impl IntoIterator<Item = Surface>,
        retained: &[Surface],
    ) {
        for surface in surfaces {
            if !retained.iter().any(|held| held.id == surface.id) {
                self.frame.release(&[surface]);
            }
        }
    }
    fn apply_tint(&mut self, input: Surface, paint: &GpuPaint) -> Result<Surface, String> {
        if !paint.visible || paint.opacity <= 0. {
            return Ok(input);
        }
        let rgb = rgb(self.scene, &paint.color)?;
        let alpha = self.scene.colors.get(&paint.color).map_or(1., |c| c[3]);
        let source = Pixel::rgba(rgb[0], rgb[1], rgb[2], alpha).opacity(paint.opacity as f32);
        if source.0[3] <= 0. {
            return Ok(input);
        }
        let b = blend(&paint.blend)?;
        let out = self.frame.run(67., input.rect, &[input], |u| {
            u[17] = b;
            u[28..32].copy_from_slice(&source.0);
        })?;
        if out.id != input.id {
            self.frame.release(&[input]);
        }
        Ok(out)
    }
    fn apply_tint_list<'a>(
        &mut self,
        mut input: Surface,
        tints: impl IntoIterator<Item = &'a GpuPaint>,
    ) -> Result<Surface, String> {
        for tint in tints {
            input = self.apply_tint(input, tint)?;
        }
        Ok(input)
    }
    fn color_controls(
        &mut self,
        input: Surface,
        controls: Option<&futureox_design_kernel::color_controls::ColorControls>,
    ) -> Result<Surface, String> {
        self.color_controls_clamped(input, controls, false, false)
    }
    fn backdrop_color_controls(
        &mut self,
        input: Surface,
        effect: &Effect,
    ) -> Result<Surface, String> {
        let clamp = effect.sketch_backdrop
            || effect
                .gradient_blur
                .as_ref()
                .is_some_and(|ramp| ramp.sketch.is_some());
        self.color_controls_clamped(
            input,
            effect.color_controls.as_ref(),
            clamp,
            effect.kind == "glass" && effect.sketch_backdrop,
        )
    }
    fn color_controls_clamped(
        &mut self,
        input: Surface,
        controls: Option<&futureox_design_kernel::color_controls::ColorControls>,
        clamp_unmanaged: bool,
        sketch_glass: bool,
    ) -> Result<Surface, String> {
        let Some(controls) = controls.filter(|c| !c.is_identity()) else {
            return Ok(input);
        };
        let settings = self.scene.color_management;
        let mut matrix = controls.backdrop_uniforms(
            settings.is_some(),
            settings.is_some_and(|color| color.uses_encoded_p3()),
            sketch_glass,
        );
        if clamp_unmanaged && settings.is_none() {
            matrix[14] = 1.;
        }
        self.frame.run(60., input.rect, &[input], |u| {
            u[36..76].copy_from_slice(&matrix)
        })
    }
    fn effects(
        &mut self,
        n: &GpuNode,
        mut planes: Vec<Surface>,
        coverage: &mut Option<Vec<Surface>>,
    ) -> Result<(Vec<Surface>, Vec<(Vec<Surface>, String)>), String> {
        let sc = n.matrix.max_scale();
        let separate_outer_shadows =
            n.separate_outer_shadows || has_blended_outer_shadow(n.mask, &n.effects);
        let mut under_shadows: Vec<(Vec<Surface>, String)> = Vec::new();
        let shares_shadow_basis = separate_outer_shadows
            || n.effects
                .iter()
                .filter(|fx| fx.visible && matches!(fx.kind.as_str(), "shadow" | "inner-shadow"))
                .take(2)
                .count()
                == 2;
        let mut shadow_basis = None;
        let mut silhouette_blurred = false;
        for (effect_index, fx) in n.effects.iter().enumerate() {
            if !fx.visible || fx.kind == "background-blur" || fx.kind == "glass" {
                continue;
            }
            let shadow_effect = matches!(fx.kind.as_str(), "shadow" | "inner-shadow");
            if shadow_effect {
                if shares_shadow_basis && shadow_basis.is_none() {
                    shadow_basis = Some(planes.clone());
                }
            } else if let Some(basis) = shadow_basis.take() {
                self.release_except(basis, &planes);
            }
            if (fx.kind == "blur" && fx.radius == 0.)
                || (fx.kind == "texture" && fx.texture_amount() == 0.)
            {
                continue;
            }
            if fx.kind == "color-controls" {
                let mut outputs = Vec::new();
                let mut shared = HashMap::new();
                for plane in &planes {
                    let next = if let Some(next) = shared.get(&plane.id) {
                        *next
                    } else {
                        let next = self.color_controls(*plane, fx.color_controls.as_ref())?;
                        shared.insert(plane.id, next);
                        next
                    };
                    outputs.push(next);
                }
                let consumed: Vec<_> = planes
                    .iter()
                    .zip(&outputs)
                    .filter(|(a, b)| a.id != b.id)
                    .map(|(a, _)| *a)
                    .collect();
                self.frame.release(&consumed);
                planes = outputs;
                continue;
            }
            // Filter each shadow from the shape at the start of its chain.
            // Compose the resulting shadow with the current stack of planes.
            if matches!(
                fx.kind.as_str(),
                "gaussian-blur" | "motion-blur" | "zoom-blur"
            ) {
                silhouette_blurred = true;
                let resolved = self.frame.run(23., n.rect, &planes, |_| {})?;
                let filtered = self.spatial_blur(resolved, n, fx, false)?;
                self.frame.release(&planes);
                if filtered.id != resolved.id {
                    self.frame.release(&[resolved]);
                }
                planes = vec![filtered; 4];
                if let Some(old) = coverage {
                    let mask = self.frame.run(23., n.rect, old, |_| {})?;
                    let filtered = self.spatial_blur(mask, n, fx, true)?;
                    self.frame.release(old);
                    if filtered.id != mask.id {
                        self.frame.release(&[mask]);
                    }
                    *old = vec![filtered; 4];
                }
            } else if fx.kind == "blur" {
                silhouette_blurred = true;
                let resolved = self.frame.run(23., n.rect, &planes, |_| {})?;
                let blurred = if fx.gradient_blur.is_some() {
                    self.progressive_layer_blur(resolved, n, fx, sc)?
                } else {
                    let radius = fx.blur_radius() * sc;
                    let device_blur = n.device_layer_blurs.iter().copied().find(|(index, _, _)| {
                        *index == effect_index
                            && radius > 0.
                            && self.scene.resolve.is_some()
                            && !self.scene.float_compositing
                            && self.frame.byte_targets()
                    });
                    if let Some((_, plan, authored)) = device_blur {
                        self.device_layer_blur(resolved, plan, authored)?
                    } else {
                        self.blur(resolved, radius, false)?
                    }
                };
                self.frame.release(&planes);
                if blurred.id != resolved.id {
                    self.frame.release(&[resolved]);
                }
                planes = vec![blurred; 4];
                if let Some(old) = coverage {
                    let mask = self.frame.run(23., n.rect, old, |_| {})?;
                    let filtered = if fx.gradient_blur.is_some() {
                        self.progressive_layer_blur(mask, n, fx, sc)?
                    } else {
                        let radius = fx.blur_radius() * sc;
                        let device_blur =
                            n.device_layer_blurs.iter().copied().find(|(index, _, _)| {
                                *index == effect_index
                                    && radius > 0.
                                    && self.scene.resolve.is_some()
                                    && !self.scene.float_compositing
                                    && self.frame.byte_targets()
                            });
                        let mask_radius =
                            device_blur.map_or(radius, |(_, plan, authored)| plan.radius(authored));
                        self.blur(mask, mask_radius, false)?
                    };
                    self.frame.release(old);
                    if filtered.id != mask.id {
                        self.frame.release(&[mask]);
                    }
                    *old = vec![filtered; 4];
                }
            } else if shadow_effect {
                let basis = shadow_basis.as_deref().unwrap_or(&planes);
                let inner = fx.kind == "inner-shadow";
                let offset = effect_paint_offset(n.matrix, fx);
                let (dx, dy) = (offset.x, offset.y);
                let geometric = geometric_shadow(n, fx, inner, silhouette_blurred);
                let knockout_masks = if geometric {
                    Some([
                        self.mask(&n.fill, 0)?,
                        self.mask(&n.fill, 1)?,
                        self.mask(&n.fill, 2)?,
                        self.mask(&n.fill, 3)?,
                    ])
                } else {
                    None
                };
                let pointwise = !geometric
                    && !(fx.shadow_knockout && n.shadow_paint_alpha.is_some())
                    && fx.radius == 0.
                    && fx.spread == 0.
                    && dx.fract() == 0.
                    && dy.fract() == 0.;
                let spread_key =
                    futureox_design_kernel::sketch_shadow_optics::spread_path_key(&n.id, fx);
                let spread_path = self.scene.shadow_spread_paths.get(&spread_key);
                // Hard shadows already sample their individual phase below. Only
                // materialize a mean when a filter or explicit spread plan needs it.
                let mut filtered = None;
                if !pointwise || spread_path.is_some() || !sc.is_finite() {
                    let resolved = if let Some(masks) = &knockout_masks {
                        self.frame.run(23., n.rect, masks, |_| {})?
                    } else {
                        self.frame.run(23., n.rect, basis, |_| {})?
                    };
                    let blurred = self.filtered_shadow_alpha(resolved, n, fx, spread_path, sc)?;
                    self.release_except([resolved], &[blurred]);
                    if pointwise {
                        self.frame.release(&[blurred]);
                    } else {
                        filtered = Some(blurred);
                    }
                }
                let color = rgb(self.scene, &fx.color)?;
                let mut outputs = Vec::new();
                let mut shared = HashMap::new();
                for (i, (plane, shape)) in planes.iter().zip(basis).enumerate() {
                    let shape_input = if inner || fx.shadow_knockout {
                        *shape
                    } else {
                        *plane
                    };
                    let geo_mask = knockout_masks.map(|masks| masks[i]);
                    let sample_input = filtered.or(geo_mask).unwrap_or(*shape);
                    let key = (
                        plane.id,
                        shape_input.id,
                        sample_input.id,
                        geo_mask.map(|m| m.id),
                    );
                    let next = if let Some(next) = shared.get(&key) {
                        *next
                    } else {
                        let mut shadow_inputs = vec![shape_input, sample_input];
                        if let Some(mask) = geo_mask {
                            shadow_inputs.push(mask);
                        }
                        let shadow = self.frame.run(6., n.rect, &shadow_inputs, |u| {
                            u[28..32].copy_from_slice(&[0., color[0], color[1], color[2]]);
                            u[32] = fx.opacity as f32
                                * self.scene.colors.get(&fx.color).map_or(1., |c| c[3]);
                            if geometric {
                                u[42] = 1.;
                            } else if fx.shadow_knockout {
                                u[41] = 1. / n.shadow_paint_alpha.unwrap_or(1.);
                            }
                            u[36..40].copy_from_slice(&[
                                1.,
                                dx as f32,
                                dy as f32,
                                f32::from(inner),
                            ]);
                        })?;
                        let next = if inner {
                            let composed =
                                self.compose(shadow, *plane, fx.effective_blend(), 1., None)?;
                            self.frame.release(&[shadow]);
                            composed
                        } else if separate_outer_shadows {
                            shadow
                        } else {
                            let composed = self.compose(*plane, shadow, "normal", 1., None)?;
                            self.frame.release(&[shadow]);
                            composed
                        };
                        shared.insert(key, next);
                        next
                    };
                    outputs.push(next);
                }
                if let Some(filtered) = filtered {
                    self.frame.release(&[filtered]);
                }
                if !inner && separate_outer_shadows {
                    under_shadows.push((outputs, fx.effective_blend().to_owned()));
                } else {
                    self.release_except(planes, shadow_basis.as_deref().unwrap_or_default());
                    planes = outputs;
                }
            } else if matches!(fx.kind.as_str(), "noise" | "texture") {
                let texture_blend = if fx.kind == "texture" {
                    blend(fx.effective_blend())?
                } else {
                    0.
                };
                let mut outputs = Vec::new();
                let mut shared = HashMap::new();
                let addresses = self.texture_parameters(n, fx)?;
                let mut noise_u = [0_f32; 256];
                if fx.kind == "noise" {
                    configure_noise_uniforms(self.scene, fx, &mut noise_u)?;
                }
                for plane in &planes {
                    let next = if let Some(next) = shared.get(&plane.id) {
                        *next
                    } else {
                        let mut inputs = vec![*plane];
                        inputs.extend(addresses);
                        let next = self.frame.run(
                            if fx.kind == "noise" { 7. } else { 8. },
                            n.rect,
                            &inputs,
                            |u| {
                                for i in 0..4 {
                                    u[20 + i] = n.inverse.0[i] as f32;
                                    u[180 + i] = n.matrix.0[i] as f32;
                                }
                                u[24..28].copy_from_slice(&[
                                    n.inverse.0[4] as f32,
                                    n.inverse.0[5] as f32,
                                    n.size[0] as f32,
                                    n.size[1] as f32,
                                ]);
                                if fx.kind == "noise" && fx.noise.is_some() {
                                    u[28..40].copy_from_slice(&noise_u[28..40]);
                                    u[44..48].copy_from_slice(&noise_u[44..48]);
                                } else if fx.kind == "texture" {
                                    u[46] = texture_blend;
                                }
                                u[42] = f32::from(fx.texture.is_some());
                                u[43] =
                                    f32::from(fx.texture.as_ref().is_some_and(|t| t.clip_to_shape));
                                u[40..42].copy_from_slice(&[
                                    if fx.kind == "noise" {
                                        fx.amount as f32
                                    } else {
                                        (fx.amount * fx.opacity * 2.) as f32
                                    },
                                    fx.opacity as f32,
                                ]);
                            },
                        )?;
                        shared.insert(plane.id, next);
                        next
                    };
                    outputs.push(next);
                }
                self.frame.release(&planes);
                planes = outputs;
            } else {
                return Err(format!("Unsupported coherent sample effect: {}", fx.kind));
            }
        }
        if let Some(basis) = shadow_basis {
            self.release_except(basis, &planes);
        }
        Ok((planes, under_shadows))
    }
}

#[cfg(test)]
mod solid_batch_admission_tests {
    use super::*;
    use futureox_design_kernel::{Engine, RenderOptions};
    use serde_json::{Value, json};

    fn compile(children: Value, nodes: Value) -> GpuScene {
        let document = json!({
            "schemaVersion": 1, "id": "d", "name": "solid batch admission",
            "pages": [{"id": "p", "name": "p", "children": children, "background": "#ffffff"}],
            "nodes": nodes
        });
        let options: RenderOptions = serde_json::from_value(json!({
            "pageId": "p", "width": 240, "height": 160, "transparent": true,
            "rasterProfile": "figma", "view": {"x": 0, "y": 0, "zoom": 1}
        }))
        .unwrap();
        let mut engine = Engine::new();
        engine.load_document(&document.to_string()).unwrap();
        engine.compile_gpu(&options).unwrap()
    }
    fn solid(id: &str, x: f64, y: f64, w: f64, h: f64) -> Value {
        json!({"id":id,"kind":"rectangle","transform":[1,0,0,1,x,y],"width":w,"height":h,
            "fills":[{"kind":"solid","color":"#336699"}]})
    }
    fn node<'a>(scene: &'a GpuScene, id: &str) -> &'a GpuNode {
        &scene.nodes[id]
    }

    #[test]
    fn whole_pixel_rectangle_runs_on_one_instanced_draw() {
        let scene = compile(json!(["a"]), json!({"a": solid("a", 10., 12., 40., 24.)}));
        let n = node(&scene, "a");
        // Shape-local bounds on the 2x export lattice: (0.5, 0.5) to (40.5, 24.5).
        assert_eq!(rect_box(&scene, n), Some([1., 1., 81., 49.]));
        assert!(batchable(&scene, n));
    }

    #[test]
    fn fractional_edges_batch_through_the_exact_sampled_program() {
        let scene = compile(
            json!(["a"]),
            json!({"a": solid("a", 10.5, 12.25, 40., 24.)}),
        );
        let n = node(&scene, "a");
        // The rectangle fast test needs whole-pixel edges, but the sampled
        // interval program classifies each coherent sample exactly, so the
        // instanced batch evaluates the same program words.
        assert_eq!(rect_box(&scene, n), None);
        assert_eq!(
            area_program_first(&scene, &n.fill),
            n.fill.area.as_ref().map(|a| a.first)
        );
        assert!(batchable(&scene, n));
        let mut out = Vec::new();
        assert!(leaf_instances(&scene, n, true, &mut out).unwrap());
        assert_eq!(out.len(), 1);
        assert!(matches!(out[0].shape, BatchShape::Area { .. }));
        // The diagnostic switch restores the historical draws.
        out.clear();
        assert!(!leaf_instances(&scene, n, false, &mut out).unwrap());
    }

    #[test]
    fn rounded_and_rotated_rectangles_batch_through_the_sampled_program() {
        let mut rounded = solid("a", 10., 12., 40., 24.);
        rounded["radii"] = json!([6, 6, 6, 6]);
        let mut rotated = solid("b", 10., 12., 40., 24.);
        let (sin, cos) = 0.5_f64.sin_cos();
        rotated["transform"] = json!([cos, sin, -sin, cos, 10., 12.]);
        let scene = compile(json!(["a", "b"]), json!({"a": rounded, "b": rotated}));
        for id in ["a", "b"] {
            let n = node(&scene, id);
            assert_eq!(rect_box(&scene, n), None, "{id}");
            assert!(batchable(&scene, n), "{id}");
            let mut out = Vec::new();
            assert!(leaf_instances(&scene, n, true, &mut out).unwrap(), "{id}");
            assert!(matches!(out[0].shape, BatchShape::Area { .. }), "{id}");
        }
    }

    #[test]
    fn translucent_solid_fill_keeps_its_layered_draw() {
        let mut painted = solid("a", 10., 12., 40., 24.);
        painted["fills"] = json!([{"kind":"solid","color":"#336699","opacity":0.5}]);
        let scene = compile(json!(["a"]), json!({"a": painted}));
        let n = node(&scene, "a");
        assert_eq!(rect_box(&scene, n), None);
        assert!(!batchable(&scene, n));
    }

    #[test]
    fn gradients_images_and_multiple_fills_are_not_solid_instances() {
        let mut gradient = solid("a", 10., 12., 40., 24.);
        gradient["fills"] = json!([{"kind":"linear","color":"#336699","angle":0.,
            "stops":[{"offset":0.,"color":"#336699"},{"offset":1.,"color":"#ffffff"}]}]);
        let mut two = solid("b", 10., 12., 40., 24.);
        two["fills"] = json!([
            {"kind":"solid","color":"#336699"},
            {"kind":"solid","color":"#ffffff"}
        ]);
        let scene = compile(json!(["a", "b"]), json!({"a": gradient, "b": two}));
        for id in ["a", "b"] {
            assert!(!batchable(&scene, node(&scene, id)), "{id}");
        }
    }

    #[test]
    fn translucent_strokes_effects_opacity_and_blend_keep_their_draws() {
        let mut stroked = solid("a", 10., 12., 40., 24.);
        stroked["strokes"] =
            json!([{"paint":{"kind":"solid","color":"#000000","opacity":0.5},"width":2.}]);
        let mut shadowed = solid("b", 10., 12., 40., 24.);
        shadowed["effects"] = json!([{"kind":"shadow","radius":4.,"color":"#000000"}]);
        let mut translucent = solid("c", 10., 12., 40., 24.);
        translucent["opacity"] = json!(0.5);
        let mut blended = solid("d", 10., 12., 40., 24.);
        blended["blend"] = json!("multiply");
        let scene = compile(
            json!(["a", "b", "c", "d"]),
            json!({"a": stroked, "b": shadowed, "c": translucent, "d": blended}),
        );
        for id in ["a", "b", "c", "d"] {
            assert!(!batchable(&scene, node(&scene, id)), "{id}");
        }
    }

    #[test]
    fn opaque_center_stroke_and_stroke_only_leaves_join_the_batch() {
        let mut painted = solid("a", 10., 12., 40., 24.);
        painted["strokes"] = json!([{"paint":{"kind":"solid","color":"#000000"},"width":2.}]);
        let stroke_only = |id: &str, opacity: f64| {
            json!({"id":id,"kind":"vector","width":40,"height":24,
            "transform":[1,0,0,1,60,12],
            "network":{
                "fillRule":"nonzero",
                "vertices":[{"id":"p","x":2,"y":2},{"id":"q","x":30,"y":4},{"id":"r","x":20,"y":20}],
                "edges":[{"id":"pq","from":"p","to":"q"},{"id":"qr","from":"q","to":"r"},{"id":"rp","from":"r","to":"p"}]
            },
            "strokes":[{"paint":{"kind":"solid","color":"#204060","opacity":opacity},"width":3.}]})
        };
        let scene = compile(
            json!(["a", "b", "c"]),
            json!({"a": painted, "b": stroke_only("b", 1.), "c": stroke_only("c", 0.5)}),
        );
        let mut out = Vec::new();
        assert!(leaf_instances(&scene, node(&scene, "a"), true, &mut out).unwrap());
        assert_eq!(out.len(), 2, "fill first, opaque stroke second");
        assert!(matches!(
            out[0].shape,
            BatchShape::Area { .. } | BatchShape::Rect { .. }
        ));
        assert!(matches!(out[1].shape, BatchShape::Area { .. }));
        assert_eq!(out[1].color[3], 1., "premultiplied stroke is opaque");
        out.clear();
        assert!(leaf_instances(&scene, node(&scene, "b"), true, &mut out).unwrap());
        assert_eq!(out.len(), 1);
        assert!(matches!(out[0].shape, BatchShape::Area { .. }));
        out.clear();
        // A translucent stroke's partial coherent coverage rounds through the
        // mask multiply on the historical path; only opaque paint is identical.
        assert!(!leaf_instances(&scene, node(&scene, "c"), true, &mut out).unwrap());
        assert!(out.is_empty());
    }

    #[test]
    fn plain_rectangles_inside_a_clipping_frame_stay_batched() {
        let frame = json!({"id":"frame","kind":"frame","clip":true,"children":["a","b"],
            "transform":[1,0,0,1,4,4],"width":80,"height":60,
            "fills":[{"kind":"solid","color":"#ffffff"}]});
        let scene = compile(
            json!(["frame"]),
            json!({"frame": frame, "a": solid("a", 10., 12., 40., 24.),
                "b": solid("b", 60., 12., 20., 24.)}),
        );
        assert!(node(&scene, "frame").clip);
        for id in ["a", "b"] {
            assert!(batchable(&scene, node(&scene, id)), "{id}");
        }
        // The frame itself owns children and a fill, so it keeps its draws.
        assert!(!batchable(&scene, node(&scene, "frame")));
    }

    #[test]
    fn rectangles_below_a_rotated_parent_use_the_sampled_program() {
        let (sin, cos) = 0.25_f64.sin_cos();
        let frame = json!({"id":"frame","kind":"frame","clip":true,"children":["a"],
            "transform":[cos, sin, -sin, cos, 40., 40.],"width":80,"height":60,
            "fills":[{"kind":"solid","color":"#ffffff"}]});
        let scene = compile(
            json!(["frame"]),
            json!({"frame": frame, "a": solid("a", 10., 12., 40., 24.)}),
        );
        let n = node(&scene, "a");
        assert_eq!(rect_box(&scene, n), None);
        // Transformed rectangles no longer satisfy the whole-pixel fast test
        // but still carry an exact sampled interval program.
        assert!(area_program_first(&scene, &n.fill).is_some());
    }

    #[test]
    fn issue_2637_multitone_noise_uniforms_use_effect_opacity_without_color_alpha() {
        let mut rect = solid("a", 0., 0., 16., 16.);
        rect["effects"] = json!([{
            "kind": "noise",
            "visible": true,
            "color": "color(srgb 0 0 0 / 0)",
            "opacity": 0.75,
            "noise": {
                "mode": "multitone",
                "noiseSize": [1.0, 1.0],
                "density": 0.5,
                "seed": 7
            }
        }]);
        let scene = compile(json!(["a"]), json!({ "a": rect }));
        let mut fx = node(&scene, "a").effects[0].clone();
        let mut uniforms = [0_f32; 256];
        configure_noise_uniforms(&scene, &fx, &mut uniforms).unwrap();
        assert!(
            (uniforms[32] - 0.75).abs() < 1e-6,
            "multitone primary alpha must equal fx.opacity (0.75), got {}",
            uniforms[32]
        );
        fx.noise.as_mut().unwrap().mode = "monotone".into();
        let mut mono = [0_f32; 256];
        configure_noise_uniforms(&scene, &fx, &mut mono).unwrap();
        assert_eq!(mono[32], 0.0, "monotone still multiplies fx.color alpha");
    }

    #[test]
    fn image_keys_separate_adjusted_textures_without_changing_plain_uris() {
        assert_eq!(
            image_key("data:image/png;base64,AA", 0, None),
            "data:image/png;base64,AA"
        );
        assert_eq!(image_key("u", 2, None), "u#2");
        assert_eq!(image_key("u", 0, Some("a")), "u#0@a");
        assert_eq!(image_key("u", 3, Some("a")), "u#3@a");
        assert_ne!(image_key("u", 0, Some("a")), image_key("u", 0, Some("b")));
        assert_eq!(image_adjust_tag(None), None);
        assert_eq!(
            image_adjust_tag(Some(
                &futureox_design_kernel::image_adjust::ImageAdjust::default()
            )),
            None
        );
        let adjust = futureox_design_kernel::image_adjust::ImageAdjust {
            exposure: 0.4,
            ..Default::default()
        };
        assert_ne!(image_adjust_tag(Some(&adjust)), None);
        for key in ["data:image/png;base64,AA", "u#2", "u#0@a", "u#3@a"] {
            let (uri, level) = image_key_parts(key);
            assert_eq!(
                image_key(uri, level, if key.contains('@') { Some("a") } else { None }),
                key
            );
        }
    }

    #[test]
    fn adjusted_image_pixels_match_the_cpu_srgb_core_and_keep_premultiplication() {
        let adjust = futureox_design_kernel::image_adjust::ImageAdjust {
            exposure: 0.8,
            contrast: 0.3,
            color: 0.4,
            temperature: 0.2,
            ..Default::default()
        };
        let straight = [128. / 255., 77. / 255., 51. / 255.];
        let expected = adjust.apply_srgb(straight);
        let mut source =
            futureox_design_kernel::blend::Surface::new(Rect::new(0, 0, 2, 1)).unwrap();
        source.pixels = vec![
            Pixel([straight[0], straight[1], straight[2], 1.]),
            Pixel([straight[0] * 0.5, straight[1] * 0.5, straight[2] * 0.5, 0.5]),
        ];
        let adjusted = adjusted_image_pixels(&source, &adjust, false);
        for (got, expected) in adjusted[0].0.iter().zip(expected.iter()) {
            assert!((got - expected).abs() < 1e-6);
        }
        // Premultiplied half-alpha input round-trips through straight alpha.
        for (got, expected) in adjusted[1].0.iter().zip(expected.iter()) {
            assert!((got - expected * 0.5).abs() < 1e-6);
        }
        // Zero alpha is never unpremultiplied.
        let mut transparent =
            futureox_design_kernel::blend::Surface::new(Rect::new(0, 0, 1, 1)).unwrap();
        transparent.pixels = vec![Pixel([0., 0., 0., 0.])];
        assert_eq!(
            adjusted_image_pixels(&transparent, &adjust, true),
            transparent.pixels
        );
    }

    #[test]
    fn geometric_shadow_gate_matches_the_cpu_knockout_conditions() {
        let ok = || geometric_shadow_gate(false, "shadow", true, Some(false), false, false, true);
        assert!(ok());
        assert!(!geometric_shadow_gate(
            true,
            "shadow",
            true,
            Some(false),
            false,
            false,
            true
        ));
        assert!(!geometric_shadow_gate(
            false,
            "inner-shadow",
            true,
            Some(false),
            false,
            false,
            true
        ));
        assert!(!geometric_shadow_gate(
            false,
            "shadow",
            false,
            Some(false),
            false,
            false,
            true
        ));
        assert!(!geometric_shadow_gate(
            false,
            "shadow",
            true,
            Some(true),
            false,
            false,
            true
        ));
        assert!(!geometric_shadow_gate(
            false, "shadow", true, None, false, false, true
        ));
        assert!(!geometric_shadow_gate(
            false,
            "shadow",
            true,
            Some(false),
            true,
            false,
            true
        ));
        assert!(!geometric_shadow_gate(
            false,
            "shadow",
            true,
            Some(false),
            false,
            true,
            true
        ));
        assert!(!geometric_shadow_gate(
            false,
            "shadow",
            true,
            Some(false),
            false,
            false,
            false
        ));
    }
}

#[cfg(test)]
mod texture_clip_atlas_tests {
    use super::*;

    #[test]
    fn unclipped_replay_binds_the_placeholder_without_building_the_clip_atlas() {
        let placeholder = Surface {
            id: 0,
            rect: Rect::new(0, 0, 1, 1),
        };
        let atlas = Surface {
            id: 7,
            rect: Rect::new(0, 0, 1024, 1024),
        };
        let mut builds = 0;
        let bind = |clipped: bool, builds: &mut u32| {
            replay_clip_input(clipped, placeholder, || {
                *builds += 1;
                Ok(atlas)
            })
            .unwrap()
        };
        assert_eq!(bind(false, &mut builds).id, placeholder.id);
        assert_eq!(builds, 0);
        assert_eq!(bind(true, &mut builds).id, atlas.id);
        assert_eq!(builds, 1);
        assert_eq!(bind(false, &mut builds).id, placeholder.id);
        assert_eq!(builds, 1);
    }
}

/// Pack a perspective paint's inverse homography into the exact uniform slots
/// consumed by `projectiveLocal` in `vector.wgsl` (matching WebGPU `renderer.ts`).
///
/// Layout:
/// - `u[192..196]` (`u(48)`): row 0 `[m0, m1, m2, 0]`
/// - `u[196..200]` (`u(49)`): preserved gradient `[cos, sin, norm, spread]`
/// - `u[200..204]` (`u(50)`): row 1 `[m3, m4, m5, 0]` (w=0 disables affine plane)
/// - `u[204..208]` (`u(51)`): row 2 `[m6, m7, m8, 0]`
/// - `u[47]` (`u(11).w`): `2.0` enables `projectiveLocal(q)`
/// - `u[252]` (`u(63).x`): `0.0` disables `fixedLinear`
fn pack_paint_projection(
    u: &mut [f32; 256],
    projection: futureox_design_kernel::spatial::PaintProjection,
) {
    let m = projection.inverse;
    u[192..196].copy_from_slice(&[m[0] as f32, m[1] as f32, m[2] as f32, 0.]);
    u[200..204].copy_from_slice(&[m[3] as f32, m[4] as f32, m[5] as f32, 0.]);
    u[204..208].copy_from_slice(&[m[6] as f32, m[7] as f32, m[8] as f32, 0.]);
    u[47] = 2.;
    u[252] = 0.;
}

#[cfg(test)]
mod paint_projection_tests {
    use super::*;

    #[test]
    fn pack_paint_projection_matches_webgpu_uniform_layout_and_preserves_gradient_angle() {
        let mut u = [0.0f32; 256];
        // Pre-populate u(49) gradient angle/spread and affine/fixed slots to verify
        // angle is preserved while affine gradient plane (u[203]) and fixedLinear (u[252]) are cleared.
        u[196..200].copy_from_slice(&[0.5, 0.866, 1.366, -2.0]);
        u[203] = 1.0;
        u[252] = 32.0;

        let projection = futureox_design_kernel::spatial::PaintProjection {
            inverse: [0.01, 0.002, -0.1, -0.001, 0.012, 0.05, 0.0004, -0.0003, 1.0],
            size: [100.0, 80.0],
        };
        pack_paint_projection(&mut u, projection);

        assert_eq!(u[47], 2.0, "u(11).w must enable projectiveLocal");
        assert_eq!(u[252], 0.0, "u(63).x must disable fixedLinear");
        assert_eq!(u[192..196], [0.01, 0.002, -0.1, 0.0]);
        assert_eq!(u[196..200], [0.5, 0.866, 1.366, -2.0]);
        assert_eq!(u[200..204], [-0.001, 0.012, 0.05, 0.0]);
        assert_eq!(u[204..208], [0.0004, -0.0003, 1.0, 0.0]);

        // Verify WGSL vector shader consumes these exact uniform slots identically to vector.glsl.
        let wgsl = futureox_design_kernel::gpu::VECTOR_SHADER;
        assert!(wgsl.contains("fn projectiveLocal(q:vec2<f32>)->vec2<f32>{let h=vec3<f32>(q,1.);let w=dot(u(51).xyz,h);if(!(abs(w)>1e-6)){return q;}return vec2<f32>(dot(u(48).xyz,h),dot(u(50).xyz,h))/w*u(6).zw;}"));
        assert!(wgsl.contains("if(u(11).w>1.5){q=projectiveLocal(q);}"));
    }

    #[test]
    fn gpu_packet_for_all_six_projected_paint_kinds_packs_non_zero_homography() {
        let mut base = serde_json::json!({
            "id": "native-gpu-proj",
            "name": "Native GPU Projection",
            "schemaVersion": 42,
            "pages": [{"id": "page", "name": "P", "children": ["stage"], "background": "#ffffff"}],
            "nodes": {
                "stage": {
                    "id": "stage", "kind": "frame", "width": 320, "height": 220,
                    "children": ["shape"],
                    "spatial": {"perspective": {"distance": 600, "visible": true}}
                },
                "shape": {
                    "id": "shape", "kind": "rectangle", "width": 120, "height": 80,
                    "transform": [1, 0, 0, 1, 100, 70],
                    "fills": [],
                    "spatial": {"pose": {
                        "rotateX": 18, "rotateY": 28, "rotateZ": 0, "depth": 0,
                        "origin": [0.5, 0.5], "backfaceVisible": true, "visible": true
                    }}
                }
            }
        });
        let stops = serde_json::json!([
            {"offset": 0.0, "color": "#2563eb"},
            {"offset": 1.0, "color": "#f97316"}
        ]);
        let png_1x1 = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
        let paints = [
            (
                "linear",
                serde_json::json!({"kind": "linear", "color": "#000000", "angle": 30, "stops": stops}),
            ),
            (
                "radial",
                serde_json::json!({"kind": "radial", "color": "#000000", "stops": stops}),
            ),
            (
                "angular",
                serde_json::json!({"kind": "angular", "color": "#000000", "angle": 15, "stops": stops}),
            ),
            (
                "diamond",
                serde_json::json!({"kind": "diamond", "color": "#000000", "angle": 0, "stops": stops}),
            ),
            (
                "image",
                serde_json::json!({"kind": "image", "color": "#000000", "image": png_1x1, "fit": "cover"}),
            ),
            (
                "mesh",
                serde_json::json!({
                    "kind": "mesh",
                    "color": "#000000",
                    "mesh": {
                        "rows": 2,
                        "columns": 2,
                        "points": [
                            {"x": 0.0, "y": 0.0, "color": "#ff0000"},
                            {"x": 1.0, "y": 0.0, "color": "#00ff00"},
                            {"x": 0.0, "y": 1.0, "color": "#0000ff"},
                            {"x": 1.0, "y": 1.0, "color": "#ffff00"}
                        ]
                    }
                }),
            ),
        ];
        let request = serde_json::json!({
            "pageId": "page", "width": 320, "height": 220, "transparent": true,
            "view": {"x": 0, "y": 0, "zoom": 1}
        });
        for (label, fill) in paints {
            base["nodes"]["shape"]["fills"] = serde_json::json!([fill]);
            let mut engine = futureox_design_kernel::renderer::Engine::new();
            engine
                .load_document(&base.to_string())
                .unwrap_or_else(|e| panic!("{label}: load failed: {e}"));
            let scene = engine
                .compile_gpu_request(&request.to_string())
                .unwrap_or_else(|e| panic!("{label}: compile_gpu_request failed: {e}"));
            let node = scene.nodes.get("shape").expect("shape GPU node");
            let paint = node.fills.first().expect("shape fill");
            let proj = paint
                .paint_projection
                .unwrap_or_else(|| panic!("{label}: missing paint_projection in GpuPaint"));
            let mut u = [0.0f32; 256];
            pack_paint_projection(&mut u, proj);
            assert_eq!(u[47], 2.0, "{label}: u[47] must be 2");
            assert!(
                u[192..195].iter().any(|&v| v != 0.0) && u[200..203].iter().any(|&v| v != 0.0),
                "{label}: packed homography rows must be non-zero"
            );
            // Perspective tilt creates non-zero projective terms u[204] or u[205].
            assert!(
                u[204].abs() > 1e-7 || u[205].abs() > 1e-7,
                "{label}: expected non-zero perspective w-row terms, got {:?}",
                &u[204..208]
            );
        }
    }
}
