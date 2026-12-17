use crate::cpu_frame_plan::{CpuFramePlan, PageHalo};
use crate::export::ExportPadding;
use crate::geometry_snapshot::Prepared;
use crate::{
    blend::{Pixel, Surface, over},
    effects,
    font::Fonts,
    math::{Point, Rect, Transform},
    memory::{Allocation, Budget, COMPOSITING_BYTES},
    paint::{Images, PlainLinearImage, Sampler},
    path::Contour,
    raster::{Coverage, Mask, RasterWorkspace, SampleMasks},
    scene::{Document, Node, Paint},
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    sync::{Arc, Mutex},
};

mod linear_shadow;
#[cfg(not(target_arch = "wasm32"))]
mod source_bands;

/// Device-pixel camera scale for 2%–25600% navigation, including DPR.
/// Pixel, path, coordinate, effect and allocation guards remain independent.
pub(crate) const MAX_CANVAS_SAMPLE_SCALE: f64 = 4096.;

/// Device camera of one analytic tile or frame. Distinct tiles share a
/// device origin, so the prefix key has to include the world camera.
#[derive(Clone, Copy, PartialEq)]
struct PrefixView {
    viewport: Rect,
    extent: Rect,
    x: u64,
    y: u64,
    zoom: u64,
    width: u32,
    height: u32,
    transparent: bool,
    grid: bool,
    checkerboard: bool,
    interactive: bool,
    compatible: bool,
    profile: crate::fidelity::RasterProfile,
}

#[derive(Clone)]
struct PrefixEntry {
    view: PrefixView,
    rect: Rect,
    pixels: Arc<Vec<Pixel>>,
}

/// Pixels of one isolated parent up to, but not including, a rigid pose.
/// Later siblings and the parent's own strokes/effects still run every time.
#[derive(Clone)]
struct PosePrefix {
    parent: String,
    edited: String,
    index: usize,
    entries: Vec<PrefixEntry>,
    bytes: usize,
}

/// Device pixels of one parent before a child index, shared with tile workers.
/// The byte cap is the existing pose-prefix allowance, not an added budget.
struct SettledCuts {
    entries: Vec<SettledCut>,
    bytes: usize,
}

struct SettledCut {
    parent: String,
    index: usize,
    view: PrefixView,
    rect: Rect,
    pixels: Arc<Vec<Pixel>>,
}

impl Default for SettledCuts {
    fn default() -> Self {
        Self {
            entries: Vec::new(),
            bytes: 0,
        }
    }
}

/// One late checkpoint in a long child list. A rigid pose after this index can
/// restore it; anything earlier still paints the list.
fn settled_cut_index(children: usize) -> Option<usize> {
    if children < 24 {
        return None;
    }
    let index = children * 4 / 5;
    (index > 0 && index < children).then_some(index)
}

const PREFIX_ENTRY_PIXELS: usize = 6_000_000;
const PREFIX_ENTRY_LIMIT: usize = 8;
const PREFIX_BYTE_LIMIT: usize = 64 * 1024 * 1024;

fn display_pressure(error: &str) -> bool {
    error == "Compositing memory budget exceeded"
        || error == "Combined filter dependency halo exceeds 2048 device pixels"
        || error == "Combined zoom source dependency halo exceeds 2048 device pixels"
        || error == "Zoom source filter halo exceeds 2048 device pixels"
        || error == "Frame compositing work budget exceeded"
        || error.starts_with("Gaussian sigma must be in")
        || error == "Layer surface exceeds 16 million pixels"
}

/// One live surface on the degraded display path. Eight of them have to fit
/// in the compositing ledger (target, layer, and filter scratch). A single
/// 16-million-pixel surface would consume the whole 256 MiB by itself.
fn display_surface_pixel_cap() -> u64 {
    let slot = std::mem::size_of::<crate::blend::Pixel>().max(1);
    ((COMPOSITING_BYTES / (8 * slot)) as u64).min(16_000_000)
}

fn fill_rgba8(buffer: &mut [u8], pixel: [u8; 4]) {
    if buffer.len() < 4 {
        return;
    }
    buffer[..4].copy_from_slice(&pixel);
    let mut filled = 4;
    while filled < buffer.len() {
        let n = filled.min(buffer.len() - filled);
        buffer.copy_within(0..n, filled);
        filled += n;
    }
}

/// Copy the overlap of an integer device-pixel camera move.
/// `dx`/`dy` are new_view − old_view. A pixel in the new frame comes from
/// `x - dx` in the old frame when that source is inside the old viewport.
pub fn shift_viewport_bytes(previous: &[u8], width: u32, height: u32, dx: i32, dy: i32) -> Vec<u8> {
    let w = width as i32;
    let h = height as i32;
    let stride = width as usize * 4;
    let mut out = vec![0u8; stride * height as usize];
    let dest_x0 = dx.max(0);
    let dest_x1 = (w + dx).min(w);
    let dest_y0 = dy.max(0);
    let dest_y1 = (h + dy).min(h);
    if dest_x1 <= dest_x0 || dest_y1 <= dest_y0 {
        return out;
    }
    let row_bytes = (dest_x1 - dest_x0) as usize * 4;
    for y in dest_y0..dest_y1 {
        let src_y = y - dy;
        let src_x = dest_x0 - dx;
        let dst = y as usize * stride + dest_x0 as usize * 4;
        let src = src_y as usize * stride + src_x as usize * 4;
        out[dst..dst + row_bytes].copy_from_slice(&previous[src..src + row_bytes]);
    }
    out
}

/// Same rows bytes as [`shift_viewport_bytes`], moved inside the frame's
/// existing allocation. Overlapping rows are copied with `memmove` in the
/// direction whose source row has not been overwritten yet, and the exposed
/// margins are zeroed exactly like the allocating form. Returns `false`
/// (frame untouched) when the storage cannot describe `width`×`height`.
pub fn shift_viewport_bytes_in_place(
    frame: &mut [u8],
    width: u32,
    height: u32,
    dx: i32,
    dy: i32,
) -> bool {
    let Some(len) = (width as usize)
        .checked_mul(4)
        .and_then(|stride| stride.checked_mul(height as usize))
    else {
        return false;
    };
    if frame.len() != len {
        return false;
    }
    let w = width as i32;
    let h = height as i32;
    let stride = width as usize * 4;
    let dest_x0 = dx.max(0);
    let dest_x1 = (w + dx).min(w);
    let dest_y0 = dy.max(0);
    let dest_y1 = (h + dy).min(h);
    if dest_x1 <= dest_x0 || dest_y1 <= dest_y0 {
        frame.fill(0);
        return true;
    }
    let row_bytes = (dest_x1 - dest_x0) as usize * 4;
    let src_x = dest_x0 - dx;
    // dy > 0 reads lower rows, so write from the bottom up; dy < 0 reads
    // higher rows, so write from the top down. Each source row is then read
    // before it can be overwritten.
    let rows: Box<dyn Iterator<Item = i32>> = if dy > 0 {
        Box::new((dest_y0..dest_y1).rev())
    } else {
        Box::new(dest_y0..dest_y1)
    };
    for y in rows {
        let src_y = y - dy;
        let dst = y as usize * stride + dest_x0 as usize * 4;
        let src = src_y as usize * stride + src_x as usize * 4;
        if dst != src {
            frame.copy_within(src..src + row_bytes, dst);
        }
    }
    // Zero every byte the shift does not overwrite: full rows outside the
    // moved band, and the horizontal margins inside it.
    for y in 0..h {
        let base = y as usize * stride;
        if y < dest_y0 || y >= dest_y1 {
            frame[base..base + stride].fill(0);
            continue;
        }
        frame[base..base + dest_x0 as usize * 4].fill(0);
        frame[base + dest_x1 as usize * 4..base + stride].fill(0);
    }
    true
}

fn copy_packed_rect(
    frame: &mut [u8],
    frame_w: u32,
    x: u32,
    y: u32,
    w: u32,
    h: u32,
    packed: &[u8],
) -> bool {
    if w == 0 || h == 0 || packed.len() != w as usize * h as usize * 4 {
        return false;
    }
    let stride = frame_w as usize * 4;
    if x as usize * 4 + w as usize * 4 > stride || y as usize + h as usize > frame.len() / stride {
        return false;
    }
    for row in 0..h as usize {
        let dst = (y as usize + row) * stride + x as usize * 4;
        let src = row * w as usize * 4;
        frame[dst..dst + w as usize * 4].copy_from_slice(&packed[src..src + w as usize * 4]);
    }
    true
}

/// Device rectangles that an integer pan must raster again: the newly
/// exposed strip, plus `halo` pixels into the overlap so viewport-edge
/// coverage and effect support are not reused from the clipped previous frame.
pub fn pan_repaint_rects(
    width: u32,
    height: u32,
    dx: i32,
    dy: i32,
    halo: i32,
) -> Vec<(u32, u32, u32, u32)> {
    let w = width as i32;
    let h = height as i32;
    let mut rects = Vec::new();
    let mut push = |x0: i32, y0: i32, x1: i32, y1: i32| {
        let x0 = x0.clamp(0, w);
        let x1 = x1.clamp(0, w);
        let y0 = y0.clamp(0, h);
        let y1 = y1.clamp(0, h);
        if x1 > x0 && y1 > y0 {
            rects.push((x0 as u32, y0 as u32, (x1 - x0) as u32, (y1 - y0) as u32));
        }
    };
    if dx > 0 {
        push(0, 0, dx + halo, h);
    } else if dx < 0 {
        push(w + dx - halo, 0, w, h);
    }
    if dy > 0 {
        push(0, 0, w, dy + halo);
    } else if dy < 0 {
        push(0, h + dy - halo, w, h);
    }
    rects
}

/// Integer device translation from a retained camera of the same frame.
/// `None` when the pictures cannot be the same samples shifted by whole pixels.
fn integer_pan_delta(
    key: &ExactViewportKey,
    byte_len: usize,
    options: &RenderOptions,
    revision: u64,
    expected: usize,
) -> Option<(i32, i32, i32)> {
    if key.revision != revision
        || key.page != options.page_id
        || key.width != options.width
        || key.height != options.height
        || key.zoom != options.view.zoom.to_bits()
        || key.profile != options.raster_profile
        || key.transparent != options.transparent
        || key.grid != options.grid
        || byte_len != expected
    {
        return None;
    }
    let old_x = f64::from_bits(key.x);
    let old_y = f64::from_bits(key.y);
    let dx = options.view.x - old_x;
    let dy = options.view.y - old_y;
    if !dx.is_finite()
        || !dy.is_finite()
        || dx.fract() != 0.
        || dy.fract() != 0.
        || old_x.fract() != options.view.x.fract()
        || old_y.fract() != options.view.y.fract()
    {
        return None;
    }
    let dx_i = dx as i32;
    let dy_i = dy as i32;
    if dx as f64 != f64::from(dx_i) || dy as f64 != f64::from(dy_i) || (dx_i == 0 && dy_i == 0) {
        return None;
    }
    let width = options.width as i32;
    let height = options.height as i32;
    if dx_i.abs() >= width || dy_i.abs() >= height {
        return None;
    }
    Some((dx_i, dy_i, dx_i.abs().saturating_add(dy_i.abs())))
}

fn color_is_opaque(color: &str) -> bool {
    crate::color::parse(color, crate::color::ColorSpace::Srgb)
        .is_ok_and(|(_, _, alpha)| alpha >= 1.)
}

fn paint_is_uniformly_opaque(paint: &crate::scene::Paint) -> bool {
    if !paint.visible || paint.opacity < 1. || paint.image.is_some() {
        return false;
    }
    match paint.kind.as_str() {
        "solid" => color_is_opaque(&paint.color),
        "linear" | "radial" | "angular" | "diamond" => {
            !paint.stops.is_empty() && paint.stops.iter().all(|stop| color_is_opaque(&stop.color))
        }
        _ => false,
    }
}

fn sharp_axis_aligned_rectangle(node: &Node, matrix: crate::math::Transform) -> bool {
    let [a, b, c, d, _, _] = matrix.0;
    matches!(node.kind.as_str(), "rectangle" | "frame" | "section")
        && node.radii.iter().all(|radius| *radius == 0.)
        && node.smoothing == 0.
        && node.path_offset == 0.
        && node.arc.is_none()
        && node.boolean_operation.is_none()
        && node.derived_path.is_none()
        && node.network.is_none()
        && node.vector_geometry.is_none()
        && b == 0.
        && c == 0.
        && a.is_finite()
        && d.is_finite()
        && a != 0.
        && d != 0.
}

/// An outer shadow under a fill is invisible only when that fill is uniformly
/// opaque and its device silhouette is the sharp rectangle described by its
/// bounds. Noise keeps that alpha. A rounded, sheared, or translucent shape
/// still shows the shadow inside the bounding box, so a crop of the box has
/// to paint the same shadow as the full frame.
fn outer_shadow_hidden_in_fill_interior(
    doc: &Document,
    node: &Node,
    prepared: &crate::geometry_snapshot::Prepared,
) -> bool {
    if !node
        .effects
        .iter()
        .any(|effect| effect.visible && effect.kind == "shadow")
    {
        return true;
    }
    if node.mask || prepared.fill_program_bounds.empty() || doc.mask_child(node).is_some() {
        return false;
    }
    if !sharp_axis_aligned_rectangle(node, prepared.matrix) {
        return false;
    }
    if node.tint_paint().is_some() || !node.background_fills().any(paint_is_uniformly_opaque) {
        return false;
    }
    node.effects
        .iter()
        .filter(|effect| effect.visible)
        .all(|effect| {
            (effect.kind == "shadow" && effect.effective_blend() == "normal")
                || effect.kind == "noise"
        })
}

fn apply_noise_surface(
    surface: &mut Surface,
    fx: &crate::scene::Effect,
    m: Transform,
    color_management: Option<crate::color::ColorSettings>,
    compatible: bool,
) -> Result<(), String> {
    let inv = m.inverse_composed(surface.rect)?;
    if let Some(np) = &fx.noise {
        let primary = crate::color::pixel(color_management, &fx.color, fx.opacity as f32)?;
        let secondary = match np.secondary_color.as_deref() {
            Some(sc) => crate::color::pixel(color_management, sc, fx.opacity as f32)?,
            None => Pixel::rgba(1., 1., 1., (fx.opacity as f32).clamp(0., 1.)),
        };
        let seed = np.seed.unwrap_or(7);
        let sx = np.noise_size[0].max(0.001);
        let sy = np.noise_size[1].max(0.001);
        let density = np.density.clamp(0., 1.) as f32;
        let blend_mode = crate::blend::BlendMode::from_name(fx.effective_blend());
        for y in surface.rect.y..surface.rect.bottom() {
            for x in surface.rect.x..surface.rect.right() {
                let i = surface.rect.index(x, y).expect("noise");
                let p = surface.pixels[i];
                if p.0[3] <= 0. || density <= 0. {
                    continue;
                }
                let q = inv.point(Point::new(f64::from(x) + 0.5, f64::from(y) + 0.5));
                let cx = (q.x / sx).floor() as i32;
                let cy = (q.y / sy).floor() as i32;
                if density < 1. && effects::noise(cx, cy, seed ^ 0x9e37_79b9) >= density {
                    continue;
                }
                let source = match np.mode.as_str() {
                    "monotone" => {
                        let v = effects::noise(cx, cy, seed ^ 0x517c_c1b7);
                        primary.opacity(v * p.0[3])
                    }
                    "duotone" => {
                        let sel = effects::noise(cx, cy, seed ^ 0x2c1b_3c6d);
                        let v = 0.5 + 0.5 * effects::noise(cx, cy, seed ^ 0x517c_c1b7);
                        let chosen = if sel < 0.5 { primary } else { secondary };
                        chosen.opacity(v * p.0[3])
                    }
                    _ => {
                        let r = effects::noise(cx, cy, seed ^ 0x1111_1111);
                        let g = effects::noise(cx, cy, seed ^ 0x2222_2222);
                        let b = effects::noise(cx, cy, seed ^ 0x3333_3333);
                        Pixel::rgba(r, g, b, (fx.opacity as f32).clamp(0., 1.) * p.0[3])
                    }
                };
                let source = if compatible {
                    source.rgba8_quantized()
                } else {
                    source
                };
                surface.pixels[i] = crate::blend::over_mode(p, source, blend_mode);
            }
        }
        return Ok(());
    }
    for y in surface.rect.y..surface.rect.bottom() {
        for x in surface.rect.x..surface.rect.right() {
            let i = surface.rect.index(x, y).expect("noise");
            let p = surface.pixels[i];
            let q = inv.point(Point::new(f64::from(x) + 0.5, f64::from(y) + 0.5));
            let density = fx.amount.max(0.01);
            let v = effects::noise(
                (q.x * density).floor() as i32,
                (q.y * density).floor() as i32,
                7,
            );
            let source = Pixel::rgba(v, v, v, fx.opacity as f32 * p.0[3]);
            surface.pixels[i] = over(
                p,
                if compatible {
                    source.rgba8_quantized()
                } else {
                    source
                },
                "soft-light",
            );
        }
    }
    Ok(())
}

/// Outer effects do not change pixels deep inside an opaque fill. A zoomed
/// view of a shadowed frame used to expand the whole frame by `blur * zoom`
/// and allocate that device buffer. Interior cameras keep the fill and a
/// zero halo; an edge that can actually show the shadow keeps the reach.
fn effect_halo_in_view(
    doc: &Document,
    node: &crate::scene::Node,
    prepared: &crate::geometry_snapshot::Prepared,
    viewport: Rect,
) -> i32 {
    let halo = prepared.halo;
    if halo <= 0 || prepared.bounds.intersect(viewport).empty() {
        return 0;
    }
    let affects_interior = node.effects.iter().any(|effect| {
        effect.visible
            && matches!(
                effect.kind.as_str(),
                "blur"
                    | "gaussian-blur"
                    | "motion-blur"
                    | "zoom-blur"
                    | "background-blur"
                    | "glass"
                    | "inner-shadow"
            )
    });
    if affects_interior || !outer_shadow_hidden_in_fill_interior(doc, node, prepared) {
        return halo;
    }
    let shape = if prepared.fill_program_bounds.empty() {
        prepared.bounds.expand(-(halo + 2))
    } else {
        prepared.fill_program_bounds
    };
    let interior = shape.expand(-halo);
    if !interior.empty()
        && viewport.x >= interior.x
        && viewport.y >= interior.y
        && viewport.right() <= interior.right()
        && viewport.bottom() <= interior.bottom()
    {
        return 0;
    }
    halo
}

/// Backdrop and pass-through filters sample the destination outside the
/// viewport. A drop shadow is painted on its own layer and only the viewport
/// intersection is kept, so the page target does not need the effect halo.
/// PNG scale, suffix and the other export-preset fields do not change pixels.
/// Any other node or document field keeps the normal invalidation path.
fn export_metadata_keeps_pixels(
    before: &Document,
    after: &Document,
    patch: &crate::editing::DocumentPatch,
) -> bool {
    if patch.nodes.is_empty() {
        return false;
    }
    if patch
        .fields
        .keys()
        .any(|key| !matches!(key.as_str(), "name" | "reviews" | "schemaVersion"))
    {
        return false;
    }
    if before.id != after.id
        || before.pages != after.pages
        || before.fonts != after.fonts
        || before.animations != after.animations
        || before.color_management != after.color_management
        || before.raster_profile != after.raster_profile
        || before.design_system != after.design_system
        || before.prototype != after.prototype
        || before.fd_compatibility != after.fd_compatibility
    {
        return false;
    }
    patch.nodes.iter().all(|(id, node)| {
        let (Some(previous), Some(updated)) = (before.nodes.get(id), after.nodes.get(id)) else {
            return false;
        };
        if node.as_ref().is_none() {
            return false;
        }
        let mut visual = previous.clone();
        visual.export_settings = updated.export_settings.clone();
        &visual == updated
    })
}

/// One node's clause of the extended-target proof (a backdrop reader, or a
/// pass-through carrier with a real filter). Shared with the cached scan so
/// both can never disagree.
fn node_needs_extended_target(n: &Node) -> bool {
    if n.backdrop_effect().is_some() {
        return true;
    }
    n.passes_backdrop()
        && n.effects
            .iter()
            .any(|e| e.visible && !matches!(e.kind.as_str(), "noise" | "color-controls"))
}

/// Per-revision scene facts that several frame-level scans each ask for.
/// Every field is a conservative superset of the walked subtrees it gates:
/// a `false` answer proves the equivalent full walk returns nothing, so
/// skipping that walk cannot change pixels. Recomputed only when the
/// content revision moves (and never retained across a dirty layout).
#[derive(Clone, Copy, Default)]
struct SceneFeatures {
    /// Any visible node carries a visible effect. Gates the page effect-halo
    /// walk, the zoom-presence walk, the pan edge-halo scan, and backdrop
    /// padding search (whose only emitters are effect-backed).
    visible_effects: bool,
    /// `zoom_support::has_zoom` would find an active zoom blur.
    zoom: bool,
    /// The scene-needs-extended-target proof over the whole document.
    extended_target: bool,
}

fn scan_scene_features(doc: &Document) -> SceneFeatures {
    let mut features = SceneFeatures::default();
    let zoom_schema = doc.schema_version >= 19;
    for n in doc.nodes.values() {
        if !n.visible {
            continue;
        }
        let mut any_visible = false;
        for e in &n.effects {
            if !e.visible {
                continue;
            }
            any_visible = true;
            if zoom_schema && e.zoom_blur.is_some_and(|z| !z.is_identity()) {
                features.zoom = true;
            }
        }
        features.visible_effects |= any_visible;
        if !features.extended_target && n.opacity > 0. && node_needs_extended_target(n) {
            features.extended_target = true;
        }
    }
    features
}

fn paints_opaque_clip_in_place(doc: &Document, node: &Node) -> bool {
    node.opacity == 1.
        && node.blend == "normal"
        && node.clip
        && node.tint_paint().is_none()
        && doc.mask_child(node).is_none()
        && !node.effects.iter().any(|effect| effect.visible)
        && !crate::individual_stroke::node_has_visible_stroke(node)
        && node
            .background_fills()
            .find(|paint| paint.visible)
            .is_some_and(|paint| {
                paint.opacity == 1.
                    && paint.blend == "normal"
                    && paint.kind != "image"
                    && crate::color::pixel(doc.color_management, &paint.color, 1.)
                        .is_ok_and(|color| color.0[3] == 1.)
                    && paint.stops.iter().all(|stop| {
                        crate::color::pixel(doc.color_management, &stop.color, 1.)
                            .is_ok_and(|color| color.0[3] == 1.)
                    })
            })
}

pub(crate) fn clipped_opaque_frame<'a>(doc: &'a Document, roots: &[String]) -> Option<&'a Node> {
    let [id] = roots else { return None };
    doc.nodes.get(id).filter(|node| {
        node.visible && node.kind == "frame" && !node.mask && paints_opaque_clip_in_place(doc, node)
    })
}

/// The regional painter can trace one ordinary glass capture through its
/// ancestors. Other neighbourhood effects, masks and chained readers keep
/// their own admission rules. This proof never authorizes less support.
fn regional_glass_page(doc: &Document, roots: &[String]) -> bool {
    fn visit(doc: &Document, id: &str, found: &mut bool) -> bool {
        let Some(n) = doc.nodes.get(id) else {
            return false;
        };
        if !n.visible || n.opacity <= 0. {
            return true;
        }
        if n.mask || doc.mask_child(n).is_some() {
            return false;
        }
        for effect in n.effects.iter().filter(|e| e.visible) {
            if *found
                || effect.kind != "glass"
                || effect.sketch_backdrop
                || effect.glass.is_none()
                || effect.gradient_blur.is_some()
                || crate::optics::GlassShape::from_node(n).is_none()
                || !n
                    .backdrop_effect()
                    .is_some_and(|fx| std::ptr::eq(fx, effect))
            {
                return false;
            }
            *found = true;
        }
        n.render_children()
            .iter()
            .all(|child| visit(doc, child, found))
    }
    let mut found = false;
    roots.iter().all(|root| visit(doc, root, &mut found)) && found
}

fn fitted_display_halo(viewport: Rect, halo: i32) -> i32 {
    if halo <= 0 {
        return 0;
    }
    let cap = display_surface_pixel_cap();
    let fits = |candidate: i32| {
        let pad = u64::from(candidate as u32).saturating_mul(2);
        let w = u64::from(viewport.w).saturating_add(pad);
        let h = u64::from(viewport.h).saturating_add(pad);
        w <= 8192 && h <= 8192 && w.saturating_mul(h) <= cap
    };
    if fits(halo) {
        return halo;
    }
    if !fits(0) {
        return 0;
    }
    let mut lo = 0_i32;
    let mut hi = halo.min(4096);
    while lo < hi {
        let mid = lo + (hi - lo + 1) / 2;
        if fits(mid) {
            lo = mid;
        } else {
            hi = mid - 1;
        }
    }
    lo
}

/// Degraded display also drops an effect whose own working surface cannot
/// share the ledger with the other live surfaces. Exact attempts never call
/// this.
fn effect_exceeds_display_budget(fx: &crate::scene::Effect, scale: f64, layer: Rect) -> bool {
    if effect_exceeds_display(fx, scale) {
        return true;
    }
    // `layer` is already expanded by `effect_outset` and clamped to the
    // degraded tile's `extent`. Only rotated Sketch progressive backdrops
    // allocate a local capture surface expanded beyond `layer`.
    let (w, h) = if fx.sketch_backdrop && fx.sketch_ramp().is_some() {
        let halo = fx.backdrop_outset(scale);
        if !halo.is_finite() || halo.ceil() > 16_000_000. {
            return true;
        }
        let pad = (halo.ceil().max(0.) as u64).saturating_mul(2);
        (
            u64::from(layer.w).saturating_add(pad),
            u64::from(layer.h).saturating_add(pad),
        )
    } else {
        (u64::from(layer.w), u64::from(layer.h))
    };
    w.saturating_mul(h) > display_surface_pixel_cap()
}

/// Oversized device-pixel filters are dropped on the degraded display retry.
/// The layer's fill and strokes stay. Exact attempts never call this.
fn effect_exceeds_display(fx: &crate::scene::Effect, scale: f64) -> bool {
    if let Some(zoom) = fx.zoom_blur {
        if !zoom.amount.is_finite() || zoom.amount * scale > 2048. {
            return true;
        }
    }
    let sigma = if fx.sketch_backdrop {
        fx.sketch_backdrop_sigma(scale)
    } else {
        fx.blur_radius().max(fx.radius) * scale
    };
    if sigma.is_finite() && sigma > 512. {
        return true;
    }
    let halo = if fx.sketch_backdrop {
        fx.backdrop_outset(scale)
    } else {
        (fx.blur_radius() * 2. + fx.spread.abs() + fx.x.abs() + fx.y.abs() + fx.material_halo())
            * scale
    };
    !halo.is_finite() || halo > 2048.
}

#[derive(Clone, Copy, Deserialize, Serialize)]
pub struct View {
    pub x: f64,
    pub y: f64,
    pub zoom: f64,
}
/// Top-level document `id` from a serialized document, read without
/// materializing nodes. Tracks container depth and string escapes so nested
/// `"id"` keys (reviews, design system records) never answer for the document.
/// Returns `None` when no plain top-level string id is present.
fn document_json_id(json: &str) -> Option<&str> {
    let bytes = json.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() && bytes[i].is_ascii_whitespace() {
        i += 1;
    }
    if bytes.get(i) != Some(&b'{') {
        return None;
    }
    i += 1;
    let mut depth = 1usize;
    let mut expect_key = true;
    while i < bytes.len() {
        match bytes[i] {
            b'"' => {
                let start = i + 1;
                let mut end = start;
                let mut escaped = false;
                while end < bytes.len() {
                    if escaped {
                        escaped = false;
                    } else if bytes[end] == b'\\' {
                        escaped = true;
                    } else if bytes[end] == b'"' {
                        break;
                    }
                    end += 1;
                }
                if end >= bytes.len() {
                    return None;
                }
                let mut after = end + 1;
                while after < bytes.len() && bytes[after].is_ascii_whitespace() {
                    after += 1;
                }
                if depth == 1 && expect_key && &json[start..end] == "id" && bytes.get(after) == Some(&b':') {
                    let mut value = after + 1;
                    while value < bytes.len() && bytes[value].is_ascii_whitespace() {
                        value += 1;
                    }
                    if bytes.get(value) != Some(&b'"') {
                        return None;
                    }
                    let value_start = value + 1;
                    let mut value_end = value_start;
                    let mut value_escaped = false;
                    while value_end < bytes.len() {
                        if value_escaped {
                            value_escaped = false;
                        } else if bytes[value_end] == b'\\' {
                            value_escaped = true;
                        } else if bytes[value_end] == b'"' {
                            return Some(&json[value_start..value_end]);
                        }
                        value_end += 1;
                    }
                    return None;
                }
                if depth == 1 {
                    expect_key = !expect_key;
                }
                i = end + 1;
            }
            b'{' | b'[' => {
                if depth == 1 {
                    expect_key = false;
                }
                depth += 1;
                i += 1;
            }
            b'}' | b']' => {
                depth = depth.checked_sub(1)?;
                if depth == 0 {
                    return None;
                }
                i += 1;
            }
            b',' => {
                if depth == 1 {
                    expect_key = true;
                }
                i += 1;
            }
            _ => i += 1,
        }
    }
    None
}
std::thread_local! {
    static ACTIVE_PATTERN_SOURCES: std::cell::RefCell<std::collections::BTreeSet<String>> =
        const { std::cell::RefCell::new(std::collections::BTreeSet::new()) };
}

struct PatternSourceGuard(String);
impl Drop for PatternSourceGuard {
    fn drop(&mut self) {
        ACTIVE_PATTERN_SOURCES.with(|set| {
            set.borrow_mut().remove(&self.0);
        });
    }
}

/// Resolve a `kind == "pattern"` paint into a tiled RGBA8 image paint by
/// rasterizing its referenced `sourceNodeId` subtree in isolated local space.
/// Returns `Ok(None)` when the pattern has no source, the source is missing or
/// hidden, or a cyclic pattern reference is encountered.
pub(crate) fn resolve_pattern_paint(
    doc: &Document,
    paint: &Paint,
) -> Result<Option<Paint>, String> {
    if paint.kind != "pattern" {
        return Ok(None);
    }
    let Some(source_id) = paint.source_node_id.as_deref() else {
        return Ok(None);
    };
    let Some(source) = doc.nodes.get(source_id) else {
        return Ok(None);
    };
    if !source.visible
        || !source.width.is_finite()
        || !source.height.is_finite()
        || source.width <= 0.
        || source.height <= 0.
    {
        return Ok(None);
    }
    let entered = ACTIVE_PATTERN_SOURCES.with(|set| {
        let mut active = set.borrow_mut();
        if active.len() >= 8 || active.contains(source_id) {
            return false;
        }
        active.insert(source_id.to_owned());
        true
    });
    if !entered {
        return Ok(None);
    }
    let _guard = PatternSourceGuard(source_id.to_owned());

    let logical_w = source.width.max(1.);
    let logical_h = source.height.max(1.);
    let max_dim = logical_w.max(logical_h);
    // Fit both axes before allocating the tile. A minimum zoom of 1/4
    // cropped the far edge of sources larger than 4096 logical pixels.
    let raster_scale = (1024.0 / max_dim).min(2.0);
    let width = (logical_w * raster_scale).ceil().clamp(1.0, 1024.0) as u32;
    let height = (logical_h * raster_scale).ceil().clamp(1.0, 1024.0) as u32;

    let mut sub_nodes = crate::scene::DocumentNodes::default();
    let mut queue = std::collections::VecDeque::new();
    let mut seen = std::collections::BTreeSet::new();
    queue.push_back(source_id.to_owned());
    while let Some(id) = queue.pop_front() {
        if !seen.insert(id.clone()) {
            continue;
        }
        let orig = doc.nodes.get(&id).ok_or("Missing pattern source layer")?;
        let mut cloned = orig.clone();
        if id == source_id {
            cloned.transform = Transform::default();
        }
        cloned.component = None;
        cloned.component_set = false;
        cloned.component_set_properties.clear();
        cloned.instance = None;
        cloned.instance_origin = None;
        cloned.bindings.clear();
        cloned.style_refs.clear();
        cloned.variable_modes.clear();
        for child in &cloned.children {
            queue.push_back(child.clone());
        }
        for p in cloned
            .fills
            .iter()
            .chain(cloned.strokes.iter().map(|s| &s.paint))
        {
            if p.kind == "pattern"
                && let Some(ref_id) = p.source_node_id.as_deref()
            {
                queue.push_back(ref_id.to_owned());
            }
        }
        sub_nodes.insert(id, cloned);
    }

    let mini_doc = Document {
        fd_compatibility: None,
        reviews: Vec::new(),
        design_system: None,
        prototype: None,
        schema_version: doc.schema_version.max(14),
        color_management: doc.color_management,
        raster_profile: Some(crate::fidelity::RasterProfile::Analytic),
        id: "pattern-source".into(),
        name: "pattern-source".into(),
        pages: vec![crate::scene::Page {
            guides: Vec::new(),
            variable_modes: Default::default(),
            id: "pattern-page".into(),
            name: "Pattern".into(),
            children: vec![source_id.to_owned()],
            background: "#ffffff".into(),
        }],
        nodes: sub_nodes,
        fonts: doc.fonts.clone(),
        animations: Vec::new(),
    };
    let mut engine = Engine::new();
    engine.install_document(mini_doc)?;
    let rgba = engine.render(&RenderOptions {
        animation: None,
        page_id: "pattern-page".into(),
        width,
        height,
        view: View {
            x: 0.,
            y: 0.,
            zoom: raster_scale,
        },
        transparent: true,
        grid: false,
        pixel_preview: None,
        raster_profile: crate::fidelity::RasterProfile::Analytic,
        interactive_effects: false,
        checkerboard: false,
    })?;
    let mut png_bytes = Vec::new();
    let mut info = png::Info::with_size(width, height);
    info.color_type = png::ColorType::Rgba;
    info.bit_depth = png::BitDepth::Eight;
    info.srgb = Some(png::SrgbRenderingIntent::Perceptual);
    let encoder =
        png::Encoder::with_info(&mut png_bytes, info).map_err(|e| e.to_string())?;
    encoder
        .write_header()
        .and_then(|mut w| w.write_image_data(&rgba))
        .map_err(|e| e.to_string())?;
    use base64::Engine as _;
    let uri = format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&png_bytes)
    );
    let mut tile = paint
        .tile
        .clone()
        .unwrap_or_else(crate::pattern_fill::PatternTile::native);
    if !tile.is_active() {
        tile.mode = crate::pattern_fill::GRID.into();
    }
    if tile.size[0] <= 0. {
        tile.size[0] = logical_w * tile.scale.max(1e-6);
    }
    if tile.size[1] <= 0. {
        tile.size[1] = logical_h * tile.scale.max(1e-6);
    }
    let mut resolved = paint.clone();
    resolved.kind = "image".into();
    resolved.fit = "cover".into();
    resolved.image = Some(std::sync::Arc::from(uri));
    resolved.source_node_id = None;
    resolved.tile = Some(tile);
    Ok(Some(resolved))
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderOptions {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub animation: Option<crate::animation::Sample>,
    pub page_id: String,
    pub width: u32,
    pub height: u32,
    pub view: View,
    #[serde(default)]
    pub transparent: bool,
    #[serde(default)]
    pub grid: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pixel_preview: Option<u8>,
    #[serde(default)]
    pub raster_profile: crate::fidelity::RasterProfile,
    /// Legacy interactive tier for explicit reference/compile APIs. Normal
    /// managed display through `render` always preserves full sampling and
    /// effects, and reports resource errors instead of silently degrading.
    #[serde(default)]
    pub interactive_effects: bool,
    /// Canvas chrome tier: paint the checkerboard under content instead of
    /// the flat page background (screen-anchored 16px cells, #fff/#eee).
    #[serde(default)]
    pub checkerboard: bool,
}
#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    pub effect_layers: usize,
    pub backdrop_reads: usize,
    pub nodes: usize,
    pub culled: usize,
    pub path_segments: usize,
    pub shaded_pixels: usize,
    pub peak_layer_pixels: usize,
    pub allocated_layer_pixels: usize,
    pub peak_compositing_bytes: usize,
}
/// Figma-shape compositing ledger (see `Engine::compositing_ledger`).
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompositingLedger {
    pub scene_peak_bytes: usize,
    pub tile_resident_bytes: usize,
    pub rendered_tile_vram_mb: u32,
    pub total_vram_mb: u32,
    pub tile_vram_ratio: f32,
    pub budget_rejections: u32,
    pub last_rejection: Option<RejectionInfo>,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RejectionInfo {
    pub requested_bytes: usize,
    pub live_bytes: usize,
}
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GpuMemoryBreakdown {
    pub texture_bytes: u64,
    pub buffer_bytes: u64,
    pub fixed_array_bytes: u64,
    pub blob_bytes: u64,
    pub peak_texture_bytes: u64,
    pub peak_buffer_bytes: u64,
    pub peak_fixed_array_bytes: u64,
    pub peak_blob_bytes: u64,
    pub peak_total_bytes: u64,
    pub total_bytes: u64,
    pub limit_bytes: u64,
    pub needs_free: bool,
    pub free_events: u32,
    pub rejections: u32,
    #[serde(flatten)]
    pub figma_axes: crate::render_telemetry::FigmaGpuMemoryAxes,
}
impl Stats {
    pub(crate) fn accumulate(&mut self, other: &Self) {
        self.effect_layers += other.effect_layers;
        self.backdrop_reads += other.backdrop_reads;
        self.nodes += other.nodes;
        self.culled += other.culled;
        self.path_segments += other.path_segments;
        self.shaded_pixels += other.shaded_pixels;
        self.allocated_layer_pixels += other.allocated_layer_pixels;
        self.peak_layer_pixels = self.peak_layer_pixels.max(other.peak_layer_pixels);
        self.peak_compositing_bytes = self
            .peak_compositing_bytes
            .max(other.peak_compositing_bytes);
    }
}
/// Render snapshots share immutable authored/derived documents. Mutating an
/// engine detaches its document, so worker and interaction edits remain isolated.
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
#[serde(transparent)]
pub(crate) struct SharedDocument(Arc<Document>);
impl SharedDocument {
    fn from_edit(mut document: Document) -> Self {
        document.nodes.share();
        document.into()
    }
}
impl From<Document> for SharedDocument {
    fn from(document: Document) -> Self {
        Self(Arc::new(document))
    }
}
impl From<SharedDocument> for Document {
    fn from(document: SharedDocument) -> Self {
        Arc::unwrap_or_clone(document.0)
    }
}
impl std::ops::Deref for SharedDocument {
    type Target = Document;
    fn deref(&self) -> &Document {
        &self.0
    }
}
impl std::ops::DerefMut for SharedDocument {
    fn deref_mut(&mut self) -> &mut Document {
        Arc::make_mut(&mut self.0)
    }
}

#[derive(Clone, Copy)]
struct RetainedPose<'a> {
    patch: &'a crate::editing::DocumentPatch,
    revision: u64,
    affine: bool,
}

enum DocumentInstall {
    Load {
        document: Document,
        measure_size: bool,
    },
    Patch {
        applied: crate::editing::AppliedDocument,
        retain_index: bool,
    },
}

// A size receipt is tied to the exact immutable authored allocation, not
// Document::PartialEq, a caller-supplied revision, or a lossy content hash.
// Weak does not keep the document alive or add a strong owner. Arc::make_mut
// detaches even a sole strong owner when a Weak exists, so an unaccounted COW
// mutation cannot silently retain this identity. Never dereference the pointer.
#[derive(Clone)]
struct RetainedSourceSize {
    source: std::sync::Weak<Document>,
    serialized_bytes: usize,
}
impl RetainedSourceSize {
    fn new(source: &SharedDocument, serialized_bytes: usize) -> Self {
        Self {
            source: Arc::downgrade(&source.0),
            serialized_bytes,
        }
    }
    fn bytes_for(&self, source: &SharedDocument) -> Option<usize> {
        (self.source.as_ptr() == Arc::as_ptr(&source.0)).then_some(self.serialized_bytes)
    }
}

/// Shared geometry for one degraded display frame. Sub-tiles keep the same
/// camera, so the flattened map is built once and reused.
struct DegradeFrame {
    epoch: u64,
    page_id: String,
    x_bits: u64,
    y_bits: u64,
    zoom_bits: u64,
    width: u32,
    height: u32,
}
struct DegradePrepared {
    epoch: u64,
    guard: Rect,
    map: HashMap<String, Prepared>,
}

/// Shared byte budget for the recent exact display viewports. The draft kept
/// two frames with a 32 MiB ceiling each; one shared budget halves the worst
/// case while still holding the common 1024×768 pair.
const EXACT_VIEWPORT_BYTES: usize = 32 * 1024 * 1024;
const EXACT_VIEWPORT_LIMIT: usize = 2;
/// Tile-sized exact frames kept for a pan. Full viewports stay on the two-slot
/// cache above. This holds a leading edge of world tiles without evicting the
/// frame a small camera step still needs to shift.
const PAN_TILE_BYTES: usize = 16 * 1024 * 1024;
const PAN_TILE_LIMIT: usize = 12;
const PAN_TILE_MAX_FRAME: usize = 1024 * 1024 * 4;

#[derive(Clone, PartialEq, Eq)]
struct ExactViewportKey {
    revision: u64,
    page: String,
    width: u32,
    height: u32,
    x: u64,
    y: u64,
    zoom: u64,
    profile: crate::fidelity::RasterProfile,
    transparent: bool,
    grid: bool,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum TiledAssembly {
    Exact,
    Preview,
    BudgetFallback,
}
struct PanRepair {
    pixels: u64,
    rects: Vec<(u32, u32, u32, u32)>,
}
struct ExactViewport {
    key: ExactViewportKey,
    bytes: Vec<u8>,
    shifted: bool,
}
struct PanTile {
    key: ExactViewportKey,
    bytes: Vec<u8>,
    mode: &'static str,
}
impl ExactViewportKey {
    fn from_options(revision: u64, options: &RenderOptions) -> Option<Self> {
        if ![options.view.x, options.view.y, options.view.zoom]
            .iter()
            .all(|value| value.is_finite())
        {
            return None;
        }
        Some(Self {
            revision,
            page: options.page_id.clone(),
            width: options.width,
            height: options.height,
            x: options.view.x.to_bits(),
            y: options.view.y.to_bits(),
            zoom: options.view.zoom.to_bits(),
            profile: options.raster_profile,
            transparent: options.transparent,
            grid: options.grid,
        })
    }
}

/// Small metadata summary of a JSON document admitted through
/// [`Engine::load_document_with_summary`].
///
/// Presentation-only hosts (for example the mobile C ABI) keep this summary
/// instead of retaining a second full [`Document`] copy while the engine owns
/// the installed model.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LoadedDocumentSummary {
    /// Number of nodes in the admitted document.
    pub node_count: usize,
    /// Id of the first page (`pages[0]`), the page single-page hosts present.
    /// Validation requires at least one page, so successful admission yields
    /// `Some`; the option mirrors the authored page list without panicking.
    pub first_page_id: Option<String>,
}

pub struct Engine {
    pub(crate) source_doc: Option<SharedDocument>,
    source_doc_bytes: Option<usize>,
    // Exact count from the last successful generic retained patch, for this
    // unchanged authored source only. This is NOT fast-lane eligibility:
    // keep source_doc_bytes and its original Some/None transitions unchanged.
    // Only the direct-interaction recount fallback may read this receipt.
    retained_source_size: Option<RetainedSourceSize>,
    text_base: Option<SharedDocument>,
    animation_base: Option<SharedDocument>,
    animation_sample: Option<crate::animation::Sample>,
    layout_dirty: bool,
    /// Pages independently prepared in `doc` while `layout_dirty` is false.
    /// `None` means either nothing is resolved (when dirty) or the complete
    /// document is resolved; `Some` keeps other pages authored until demanded.
    layout_resolved_pages: Option<std::collections::BTreeSet<String>>,
    layout_noop_verified: bool,
    pub(crate) doc: Option<SharedDocument>,
    pub fonts: Fonts,
    images: Images,
    rendering_png_region: bool,
    /// Device rectangle of a PNG export. Tile blurs stay inside it so they
    /// match one full-frame analytic render of that same rectangle.
    png_frame: Option<Rect>,
    pub(crate) paths: HashMap<String, crate::path::SharedPaths>,
    pub(crate) local_strokes: crate::resident_strokes::ResidentStrokes,
    pub(crate) stats: Stats,
    /// Figma-shape compositing ledger state (see `compositing_ledger`):
    /// cross-render scene peak, pressure events from budget rejections.
    scene_peak_bytes: usize,
    budget_rejections: u32,
    last_rejection: Option<(usize, usize)>,
    /// Display-only retry after a halo or compositing-budget failure. Exact
    /// export and the first attempt stay on the original path.
    display_degrade: bool,
    display_budget_cache: Option<((u64, String, u64, u32, u32), bool)>,
    degrade_epoch: u64,
    degrade_frame: Option<DegradeFrame>,
    degrade_prepared: Option<DegradePrepared>,
    /// Four-bucket GPU memory ledger (see `gpu_memory_breakdown`). The
    /// kernel itself allocates no GPU memory; the ledger is shared state a
    /// host installs into the allocating device (`NativeGpu`) so the export
    /// reports real allocation-side facts, never estimates.
    gpu_memory: crate::memory::GpuMemoryLedger,
    linear_tiles: std::collections::HashMap<(usize, [i32; 2]), (u64, std::sync::Arc<Vec<Pixel>>)>,
    linear_tiles_order: Vec<(usize, [i32; 2])>,
    linear_tiles_options: Option<(
        String,
        crate::render_instruction::InstructionOptions,
        crate::render_instruction::ColorSpaceId,
    )>,
    /// Bumped whenever the document or fonts change the flattened-geometry
    /// lineage, keying the camera-scoped prepare cache in `gpu.rs`.
    pub(crate) geo_revision: u64,
    // A one-step, engine-owned proof. Arbitrary patches, font changes and
    // skipped poses cannot borrow it: both revisions must match the consumer.
    pub(crate) interaction_transform_revision: Option<(u64, u64, Vec<String>)>,
    pub(crate) camera_prepare: Option<crate::gpu::CameraPrepare>,
    /// CPU prepare maps keyed by camera and guard. A pose drops only the moved
    /// subtree, so the next frame does not flatten unmoved siblings.
    cpu_geometry: crate::pose_geometry::PoseGeometryCache,
    pending_cpu_geometry: Option<crate::pose_geometry::PoseGeometryCache>,
    /// Translation-free straight polylines shared by every camera at one zoom.
    pub(crate) line_basis: crate::pose_geometry::LineBasisCache,
    pub(crate) world_support: Option<crate::world_support::Cache>,
    // Private render-only projection context, never deserialized from a file
    // or request and never installed into an authored/editable engine.
    pub(crate) source_compile_context: Option<crate::gpu::SourceCompileContext>,
    // Move, never duplicate, the prior camera until the new derived document
    // is known. Only identical topology/configuration can retain its clean nodes.
    pending_camera: Option<(
        SharedDocument,
        Option<crate::gpu::CameraPrepare>,
        Option<crate::world_support::Cache>,
        Option<crate::dirty_region::PageSupportCache>,
        bool,
    )>,
    // Layout dependency proof does not require a warm camera. The old source
    // must already equal its resolved document; otherwise retain full resolve.
    pending_layout: Option<SharedDocument>,
    pub(crate) camera_residency: crate::gpu::CameraResidency,
    pub(crate) frame_scene: crate::gpu::FrameSceneContext,
    pub(crate) page_support: Option<crate::dirty_region::PageSupportCache>,
    pub(crate) render_index: Option<Arc<crate::render_index::RenderIndex>>,
    /// Sketch-parity tiled renderer state (tile residency, instructions,
    /// caches, telemetry). Lazily created so export-only engines pay nothing.
    tiled: Option<crate::tiled_renderer::TiledRenderer>,
    /// Recent exact analytic viewports. A repeat or a reversal copies them
    /// while the shared byte budget admits the frame.
    exact_viewports: Vec<ExactViewport>,
    pan_tiles: Vec<PanTile>,
    /// Last off-bucket analytic camera that missed the exact viewport cache.
    /// A second consecutive miss for the same key admits the frame; changing
    /// cameras never copies a whole frame into the cache.
    settled_off_bucket_exact: Option<ExactViewportKey>,
    /// Decoded image placements reused when a later pan keeps the same
    /// source-coordinate bits. Not a GPU budget and not a second decode.
    image_planes: crate::image_plane::ImagePlaneCache,
    analytic_backdrop_page: Option<(u64, String, bool)>,
    /// Cached per-revision scene effect facts (see `SceneFeatures`).
    scene_features: Option<(u64, SceneFeatures)>,
    /// Cached per-revision root cull classification for the unplanned path.
    plain_root_cache: Option<(
        u64,
        String,
        std::sync::Arc<Vec<Option<crate::display_cull::PlainBox>>>,
    )>,
    /// Reused analytic pixels in front of one rigid pose. Workers clone the
    /// entries. Settled cuts are shared so a later tile can restore pixels
    /// captured while the previous frame was painted.
    pose_prefix: Option<PosePrefix>,
    settled_cuts: Arc<Mutex<SettledCuts>>,
    /// Export-only. Layer-blur 2×2s whose byte average is a false half.
    /// Cleared at the start of every surface render and consumed by the
    /// figma tile resolver. Not a document or stats field.
    false_half_fixes: Vec<crate::fidelity::FalseHalfFix>,
}
impl Default for Engine {
    fn default() -> Self {
        Self::new()
    }
}
impl Engine {
    pub fn new() -> Self {
        Self::with_fonts(Fonts::new())
    }
    /// Independent document/render state with shared, prevalidated font
    /// resources. Loading or editing one engine cannot mutate another engine.
    pub fn with_fonts(fonts: Fonts) -> Self {
        Self {
            source_doc: None,
            source_doc_bytes: None,
            retained_source_size: None,
            text_base: None,
            animation_base: None,
            animation_sample: None,
            layout_dirty: true,
            layout_resolved_pages: None,
            layout_noop_verified: false,
            doc: None,
            fonts,
            images: Images::default(),
            rendering_png_region: false,
            png_frame: None,
            paths: HashMap::new(),
            local_strokes: Default::default(),
            stats: Stats::default(),
            scene_peak_bytes: 0,
            budget_rejections: 0,
            last_rejection: None,
            display_degrade: false,
            display_budget_cache: None,
            degrade_epoch: 0,
            degrade_frame: None,
            degrade_prepared: None,
            gpu_memory: crate::memory::GpuMemoryLedger::default(),
            linear_tiles: std::collections::HashMap::new(),
            linear_tiles_order: Vec::new(),
            linear_tiles_options: None,
            geo_revision: 0,
            interaction_transform_revision: None,
            camera_prepare: None,
            cpu_geometry: crate::pose_geometry::PoseGeometryCache::default(),
            pending_cpu_geometry: None,
            line_basis: crate::pose_geometry::LineBasisCache::default(),
            world_support: None,
            source_compile_context: None,
            pending_camera: None,
            pending_layout: None,
            camera_residency: crate::gpu::CameraResidency::default(),
            frame_scene: crate::gpu::FrameSceneContext::default(),
            page_support: None,
            render_index: None,
            tiled: None,
            exact_viewports: Vec::new(),
            pan_tiles: Vec::new(),
            settled_off_bucket_exact: None,
            image_planes: crate::image_plane::ImagePlaneCache::default(),
            analytic_backdrop_page: None,
            scene_features: None,
            plain_root_cache: None,
            pose_prefix: None,
            settled_cuts: Arc::new(Mutex::new(SettledCuts::default())),
            false_half_fixes: Vec::new(),
        }
    }
    pub fn load_font(&mut self, data: &[u8]) -> Result<(), String> {
        self.prepare_animation(None)?;
        self.fonts.load(data)?;
        if self.has_sketch_masks() {
            self.doc = self.source_doc.clone();
        }
        self.layout_dirty = true;
        self.layout_resolved_pages = None;
        self.layout_noop_verified = false;
        self.pending_camera = None;
        self.pending_layout = None;
        self.paths.clear();
        self.geo_revision += 1;
        self.pose_prefix = None;
        self.clear_settled_cuts();
        self.camera_prepare = None;
        self.cpu_geometry.clear();
        self.pending_cpu_geometry = None;
        self.line_basis.clear();
        self.camera_residency.clear();
        self.world_support = None;
        self.page_support = None;
        self.source_compile_context = None;
        Ok(())
    }
    pub fn install_local_fonts(&mut self, resources: &str) -> Result<usize, String> {
        self.prepare_animation(None)?;
        let count = self.fonts.install_local_fonts_json(resources)?;
        if self.source_doc.is_some() {
            self.doc = self.source_doc.clone();
        }
        self.text_base = None;
        self.layout_dirty = true;
        self.layout_resolved_pages = None;
        self.layout_noop_verified = false;
        self.pending_camera = None;
        self.pending_layout = None;
        self.paths.clear();
        self.geo_revision += 1;
        self.pose_prefix = None;
        self.clear_settled_cuts();
        self.camera_prepare = None;
        self.cpu_geometry.clear();
        self.pending_cpu_geometry = None;
        self.line_basis.clear();
        self.camera_residency.clear();
        self.world_support = None;
        self.page_support = None;
        self.source_compile_context = None;
        self.invalidate_frame_scene_request();
        Ok(count)
    }
    pub fn color_settings(&self) -> Option<crate::color::ColorSettings> {
        self.doc.as_ref().and_then(|d| d.color_management)
    }
    /// Whether the loaded document (or the lazy-source cold shell carrying its
    /// receipt) admits the encoded-sRGB integer 16-bit PNG exception.
    pub fn encoded_srgb_declaration(&self) -> bool {
        self.images.encoded_srgb()
    }
    pub(crate) fn static_scene_revision(&self) -> Option<(u64, bool, bool)> {
        let source = self.source_doc.as_ref()?;
        (!self.layout_dirty && source.animations.is_empty() && self.animation_sample.is_none())
            .then(|| {
                (
                    self.geo_revision,
                    self.fonts.glyph_origin_quantization(),
                    self.image_mips(),
                )
            })
    }
    /// Rendering-side glyph-origin quantisation (Sketch's
    /// `allowFontSubpixelQuantization` counterpart). Default off; toggling
    /// does not bump the content revision because layout and caret geometry
    /// keep the shaped fractional grid — hosts opt in per presentation.
    pub fn set_text_quantization(&mut self, on: bool) {
        if self.fonts.glyph_origin_quantization() != on {
            self.pose_prefix = None;
            self.clear_settled_cuts();
            // Quantisation changes glyph pixels without bumping the content
            // revision, so older paths and frames cannot be recalled.
            self.exact_viewports.clear();
            self.pan_tiles.clear();
            self.settled_off_bucket_exact = None;
            self.tiled = None;
            self.paths.clear();
            self.line_basis.clear();
            self.camera_prepare = None;
            self.pending_camera = None;
            self.cpu_geometry.clear();
            self.pending_cpu_geometry = None;
            self.world_support = None;
            self.page_support = None;
        }
        self.fonts.set_glyph_origin_quantization(on);
    }
    #[cfg(not(target_arch = "wasm32"))]
    pub(crate) fn set_source_bitmaps(
        &mut self,
        access: Option<crate::source_bitmap_pixels::Access>,
    ) {
        self.pose_prefix = None;
        self.clear_settled_cuts();
        self.exact_viewports.clear();
        self.pan_tiles.clear();
        self.settled_off_bucket_exact = None;
        self.images.source = access;
    }
    pub fn image_data(&mut self, uri: &str) -> Result<Arc<Surface>, String> {
        self.images.image(uri)
    }
    pub fn image_at_level(&mut self, uri: &str, level: u32) -> Result<Arc<Surface>, String> {
        self.images.image_at(uri, level)
    }
    #[cfg(target_arch = "wasm32")]
    pub(crate) fn image_at_selected_level(
        &mut self,
        uri: &str,
        level: u32,
    ) -> Result<Arc<Surface>, String> {
        self.images.image_at_selected_level(uri, level)
    }
    // Region export can temporarily replace the page roots, their transforms
    // and frame fills without changing geo_revision. Neither side may reuse
    // the other's positional cull table or page-wide effect classifications.
    pub(crate) fn invalidate_page_projection(&mut self) {
        self.plain_root_cache = None;
        self.analytic_backdrop_page = None;
        self.scene_features = None;
    }

    pub(crate) fn with_png_region<T>(
        &mut self,
        sketch_footprint: bool,
        frame: Rect,
        render: impl FnOnce(&mut Self) -> T,
    ) -> T {
        let region = std::mem::replace(&mut self.rendering_png_region, true);
        let previous = self.png_frame.replace(frame);
        let footprint = std::mem::replace(&mut self.images.sketch_png_footprint, sketch_footprint);
        let result = render(self);
        self.images.sketch_png_footprint = footprint;
        self.png_frame = previous;
        self.rendering_png_region = region;
        result
    }

    pub fn set_image_mips(&mut self, mips: bool) {
        if self.image_mips() != mips {
            self.pose_prefix = None;
            self.clear_settled_cuts();
            // Mip selection changes image samples without bumping the content
            // revision, so cached viewport bytes cannot be recalled across it.
            self.exact_viewports.clear();
            self.pan_tiles.clear();
            self.settled_off_bucket_exact = None;
            self.tiled = None;
            self.image_planes = crate::image_plane::ImagePlaneCache::default();
        }
        self.images.set_mip_enabled(mips);
    }
    pub fn image_mips(&self) -> bool {
        self.images.mips_enabled()
    }
    /// Compatibility hook: normal display no longer memoises quality loss.
    pub fn clear_degraded_scopes(&mut self) {}
    pub fn load_document(&mut self, json: &str) -> Result<(), String> {
        self.admit_document_json(json, true).map(|_| ())
    }
    /// Parse, validate and install a JSON document in one pass and return a
    /// small summary for hosts that need page/node metadata without retaining
    /// a second [`Document`] copy.
    ///
    /// Input acceptance and atomicity are identical to [`Self::load_document`]:
    /// the same JSON byte capacity check, full-document validation (including
    /// fonts and embedded resources), and rejection-leaves-prior-state rule
    /// apply. Unlike `load_document`, this presentation-oriented entry point
    /// skips the serialized-size receipt used only by later edit fast paths;
    /// edits measure it lazily when needed.
    pub fn load_document_with_summary(
        &mut self,
        json: &str,
    ) -> Result<LoadedDocumentSummary, String> {
        self.admit_document_json(json, false)
    }
    fn admit_document_json(
        &mut self,
        json: &str,
        measure_size: bool,
    ) -> Result<LoadedDocumentSummary, String> {
        crate::capacity::check_document_bytes(json.len())?;
        // A foreign ID is only a cache hint. Keep the entire admitted scene,
        // source and revision until the replacement passes every fallible step.
        if self.doc.as_ref().is_some_and(|current| {
            document_json_id(json).is_some_and(|id| !id.is_empty() && id != current.id)
        }) {
            self.evict_document_caches();
        }
        let doc: Document = serde_json::from_str(json).map_err(|e| e.to_string())?;
        let summary = LoadedDocumentSummary {
            node_count: doc.nodes.len(),
            first_page_id: doc.pages.first().map(|page| page.id.clone()),
        };
        self.install_document_policy(DocumentInstall::Load {
            document: doc,
            measure_size,
        })?;
        Ok(summary)
    }
    /// Drop per-document residency only at the commit point, preserving
    /// fonts, decoded images, the GPU ledger and the revision counter.
    fn release_document_scene_state(&mut self) {
        self.doc = None;
        self.source_doc = None;
        self.source_doc_bytes = None;
        self.retained_source_size = None;
        self.text_base = None;
        self.animation_base = None;
        self.animation_sample = None;
        self.pending_layout = None;
        self.layout_dirty = true;
        self.layout_resolved_pages = None;
        self.layout_noop_verified = false;
        self.render_index = None;
        self.interaction_transform_revision = None;
        self.degrade_frame = None;
        self.degrade_prepared = None;
        self.false_half_fixes.clear();
        self.invalidate_frame_scene_request();
        // Tile flags and worker limits belong to the host. Retire pixels
        // after admission without replacing the configured renderer.
        if let Some(tiled) = self.tiled.as_mut() {
            tiled.remove_all_tiles_and_clear_dirty_regions();
        }
        self.evict_document_caches();
    }
    fn evict_document_caches(&mut self) {
        self.paths.clear();
        self.local_strokes.clear();
        self.pending_camera = None;
        self.pending_cpu_geometry = None;
        self.camera_prepare = None;
        self.cpu_geometry.clear();
        self.line_basis.clear();
        self.world_support = None;
        self.page_support = None;
        self.camera_residency.clear();
        self.source_compile_context = None;
        self.exact_viewports.clear();
        self.pan_tiles.clear();
        self.settled_off_bucket_exact = None;
        self.linear_tiles.clear();
        self.linear_tiles_order.clear();
        self.linear_tiles_options = None;
        self.pose_prefix = None;
        self.clear_settled_cuts();
        self.display_budget_cache = None;
        self.analytic_backdrop_page = None;
        self.scene_features = None;
        self.plain_root_cache = None;
        self.image_planes = crate::image_plane::ImagePlaneCache::default();
    }
    /// Native source storage supplies an already parsed complete model. Its
    /// logical byte size is independent of a JS/WASM transfer allowance; all
    /// ordinary scene, font, layout and rendering validation still applies.
    #[cfg(not(target_arch = "wasm32"))]
    pub(crate) fn load_source_document(&mut self, document: Document) -> Result<(), String> {
        // Native indexed source navigation has no whole-document edit receipt.
        // Validation is mandatory; an optional normalized JSON size used only
        // by the small-edit fast path need not serialize the whole source here.
        self.install_document_policy(DocumentInstall::Load {
            document,
            measure_size: false,
        })
    }
    #[cfg(not(target_arch = "wasm32"))]
    pub(crate) fn release_source_compile_caches(&mut self) {
        self.camera_prepare = None;
        self.cpu_geometry.clear();
        self.pending_cpu_geometry = None;
        self.line_basis.clear();
        self.world_support = None;
        self.camera_residency.clear();
        self.paths.clear();
        self.local_strokes = Default::default();
        self.page_support = None;
        self.pose_prefix = None;
        self.display_budget_cache = None;
        self.clear_settled_cuts();
    }
    pub(crate) fn authored_document(&self) -> Option<&Document> {
        self.source_doc.as_deref()
    }
    #[cfg(not(target_arch = "wasm32"))]
    pub(crate) fn cold_source_shell(
        &self,
        settings: Option<crate::color::ColorSettings>,
        encoded_srgb: bool,
    ) -> Result<Engine, String> {
        let mut next = Engine::with_fonts(self.fonts.with_resources(&Default::default())?);
        next.set_image_mips(self.image_mips());
        next.images.set_color_settings(settings);
        next.images.set_encoded_srgb(encoded_srgb);
        next.gpu_memory = self.gpu_memory.clone();
        Ok(next)
    }
    #[cfg(all(not(target_arch = "wasm32"), feature = "mapped-source-snapshot"))]
    pub(crate) fn park_source_authority(&mut self) {
        // An immutable source still owns every record on disk. Retire only
        // materialized CPU authority; keep the one live transfer/resource scope.
        self.source_doc = None;
        self.doc = None;
        self.source_doc_bytes = None;
        self.retained_source_size = None;
        self.text_base = None;
        self.animation_base = None;
        self.animation_sample = None;
        self.layout_dirty = true;
        self.layout_resolved_pages = None;
        self.layout_noop_verified = false;
        self.pending_camera = None;
        self.pending_layout = None;
        self.render_index = None;
        self.tiled = None;
        self.linear_tiles.clear();
        self.linear_tiles_order.clear();
        self.linear_tiles_options = None;
        self.release_source_compile_caches();
    }
    /// A private render working set, only after an authenticated archive has
    /// proved independent root closure. Never installed as a preparation lane's
    /// authored state; edits/exports materialize that lane's complete source.
    #[cfg(all(not(target_arch = "wasm32"), feature = "mapped-source-snapshot"))]
    pub(crate) fn resolve_source_projection(
        &mut self,
        document: Document,
        revision: u64,
    ) -> Result<Engine, String> {
        let mut compiler = Engine::with_fonts(self.fonts.clone());
        compiler.images = self.images.clone();
        compiler.load_source_document(document)?;
        compiler.resolve_layout()?;
        compiler.geo_revision = revision;
        self.fonts = compiler.fonts.clone();
        self.images = compiler.images.clone();
        Ok(compiler)
    }

    /// Freeze node payloads only when this source first needs a private
    /// projection. A source with no derived changes can share this allocation
    /// with the authored owner as well.
    #[cfg(not(target_arch = "wasm32"))]
    pub(crate) fn share_resolved_source_nodes(&mut self) {
        let resolved = self.doc.as_mut().expect("resolved source document");
        if resolved.nodes.is_shared() {
            return;
        }
        let same_snapshot = self
            .source_doc
            .as_ref()
            .is_some_and(|authored| Arc::ptr_eq(&authored.0, &resolved.0));
        if same_snapshot {
            self.source_doc = None;
        }
        resolved.nodes.share();
        if same_snapshot {
            self.source_doc = Some(resolved.clone());
        }
    }

    #[cfg(not(target_arch = "wasm32"))]
    pub(crate) fn resolved_source_compiler(
        &self,
        nodes: crate::scene::DocumentNodes,
        page_id: &str,
        revision: u64,
    ) -> Result<Engine, String> {
        let source = self.doc.as_ref().ok_or("Missing resolved source")?;
        let page = source
            .pages
            .iter()
            .find(|p| p.id == page_id)
            .ok_or("Missing source page")?
            .clone();
        // Keep render-relevant Sketch provenance for the demanded nodes.
        // Inert metadata outside this working set remains with the source.
        let mut render_metadata = serde_json::Map::new();
        let mut has_sketch_gradient = false;
        for node in nodes.values() {
            crate::render_cancellation::checkpoint()?;
            let mut bindings = serde_json::Map::new();
            for key in [
                "sketchSourceBitmap",
                "sketchSourceCoverImageFill",
                "sketchSourceGroup",
                "sketchPortableZoomBlur",
                crate::sketch_round::RECEIPT,
                crate::sketch_round::IMPLICIT_RECEIPT,
            ] {
                if crate::interop::sketch_binding(source, node, key) == Some("true") {
                    bindings.insert(key.into(), serde_json::json!("true"));
                }
            }
            if (node.backdrop_effect().is_some()
                || node.effects.iter().any(|effect| effect.visible))
                && crate::interop::sketch_binding(source, node, "sketchSourceBlur").is_some()
            {
                // The painter checks presence only. The raw archive payload
                // belongs to the complete document's exporter.
                bindings.insert("sketchSourceBlur".into(), serde_json::json!(""));
            }
            if let Some(raw) =
                crate::interop::sketch_binding(source, node, "sketchLineSpacingBehaviour")
            {
                bindings.insert("sketchLineSpacingBehaviour".into(), serde_json::json!(raw));
            }
            if crate::interop::sketch_binding(source, node, "sketchSourceStyleFontDescriptor")
                .is_some()
            {
                bindings.insert(
                    "sketchSourceStyleFontDescriptor".into(),
                    serde_json::json!(""),
                );
            }
            if node
                .fills
                .first()
                .is_some_and(|paint| paint.kind == "linear")
                && let Some(binding) = crate::sketch_gradient::render_paint_binding(source, node)
            {
                has_sketch_gradient = true;
                bindings.insert("sketchSourceGradients".into(), binding);
            }
            if !bindings.is_empty() {
                render_metadata.insert(node.id.clone(), serde_json::json!({"bindings":bindings}));
            }
        }
        let design_system = (!render_metadata.is_empty()).then(|| {
            let mut sketch_containers =
                std::collections::BTreeMap::from([("nodeMetadata".into(), render_metadata.into())]);
            if has_sketch_gradient {
                sketch_containers.insert("sketchDocumentColorSpace".into(), serde_json::json!(1));
            }
            crate::design_system::DesignSystem {
                sketch_containers,
                ..Default::default()
            }
        });
        // This already-resolved projection can compile but cannot edit/export.
        let document = Document {
            fd_compatibility: None,
            reviews: vec![],
            design_system,
            prototype: None,
            schema_version: source.schema_version,
            color_management: source.color_management,
            raster_profile: source.raster_profile,
            id: source.id.clone(),
            name: source.name.clone(),
            pages: vec![page],
            nodes,
            fonts: Default::default(),
            animations: vec![],
        };
        let mut compiler = Engine::new();
        compiler.fonts = self.fonts.clone();
        compiler.images = self.images.clone();
        let document = SharedDocument::from(document);
        compiler.source_doc = Some(document.clone());
        compiler.doc = Some(document);
        compiler.layout_dirty = false;
        compiler.layout_noop_verified = false;
        compiler.geo_revision = revision;
        Ok(compiler)
    }
    pub fn apply_document_patch(
        &mut self,
        patch: &crate::editing::DocumentPatch,
    ) -> Result<(), String> {
        self.apply_document_patch_with_damage(patch).map(|_| ())
    }
    pub fn apply_document_patch_with_damage(
        &mut self,
        patch: &crate::editing::DocumentPatch,
    ) -> Result<crate::dirty_region::PatchDamage, String> {
        self.apply_document_patch_with_display_damage(patch, None)
    }
    pub(crate) fn apply_document_patch_with_display_damage(
        &mut self,
        patch: &crate::editing::DocumentPatch,
        display_damage: Option<(f64, &mut Option<crate::dirty_region::AnalyticDisplayDamage>)>,
    ) -> Result<crate::dirty_region::PatchDamage, String> {
        if self.layout_resolved_pages.is_some() {
            self.resolve_layout()?;
        }
        if self.inert_boolean_pose(patch) {
            let transforms: std::collections::BTreeMap<_, _> = patch
                .nodes
                .iter()
                .map(|(id, node)| (id.clone(), node.as_ref().unwrap().transform))
                .collect();
            let affine = transforms
                .iter()
                .any(|(id, transform): (&String, &Transform)| {
                    self.source_doc.as_ref().unwrap().nodes[id].transform.0[..4] != transform.0[..4]
                });
            if self.apply_retained_pose(RetainedPose {
                patch,
                revision: self.geo_revision,
                affine,
            })? {
                if let Some(bytes) = self.source_doc_bytes.take() {
                    self.retained_source_size = Some(RetainedSourceSize::new(
                        self.source_doc.as_ref().unwrap(),
                        bytes,
                    ));
                }
                return Ok(crate::dirty_region::PatchDamage {
                    full: false,
                    reason: None,
                    bounds: None,
                    rects: Some(vec![]),
                    translation_only: None,
                });
            }
        }
        let pose = self.retained_pose(patch, true);
        let translation = pose.is_some_and(|proof| !proof.affine);
        if patch.nodes.len() <= crate::dirty_region::MAX_INDEXED_POSE_NODES
            && let Some(proof) = pose
        {
            let source = self.source_doc.as_ref().unwrap();
            let resolved = self.doc.as_ref().unwrap();
            let index = self.render_index.as_ref().unwrap();
            let transforms: std::collections::BTreeMap<_, _> = patch
                .nodes
                .iter()
                .map(|(id, node)| {
                    let next = node.as_ref().unwrap();
                    let transform = Self::resolved_pose_transform(
                        &source.nodes[id],
                        next,
                        &resolved.nodes[id],
                        proof.affine,
                    )
                    .unwrap_or(next.transform);
                    (id.clone(), transform)
                })
                .collect();
            if let Some(damage) = crate::dirty_region::resolved_leaf_pose_damage_indexed(
                resolved,
                index,
                &transforms,
                &self.fonts,
            ) {
                let computed_display = if translation
                    && !damage.full
                    && let Some((native_zoom, _)) = &display_damage
                    && damage.rects.as_ref().is_some_and(|rects| rects.len() > 2)
                    && patch.nodes.len() == 1
                    && let Some((id, _)) = patch.nodes.first_key_value()
                {
                    crate::dirty_region::analytic_display_damage(
                        resolved,
                        &index.parents,
                        id,
                        transforms[id],
                        *native_zoom,
                        &self.fonts,
                    )
                } else {
                    None
                };
                // The existing pose entry validates changed nodes and exact
                // serialized-size deltas before mutating any snapshot.
                if self.apply_retained_pose(proof)? {
                    if let Some((_, slot)) = display_damage {
                        *slot = computed_display;
                    }
                    // Ordinary patches retain only the exact size receipt,
                    // not the stronger whole-install/root-translation gate.
                    if let Some(bytes) = self.source_doc_bytes.take() {
                        self.retained_source_size = Some(RetainedSourceSize::new(
                            self.source_doc.as_ref().unwrap(),
                            bytes,
                        ));
                    }
                    return Ok(damage);
                }
            }
        }
        // Unknown optical read dependencies still invalidate all paint. A
        // proven translation need not clone the entire authored document just
        // to discover that same conservative certificate.
        if self.source_doc_bytes.is_some()
            && patch.nodes.len() <= 16
            && translation
            && crate::dirty_region::has_unbounded_backdrop_for_patch(
                self.source_doc.as_ref().unwrap(),
                patch,
            )
        {
            if self.apply_retained_pose(pose.unwrap())? {
                return Ok(crate::dirty_region::PatchDamage {
                    full: true,
                    reason: Some("glass-effect"),
                    bounds: None,
                    rects: None,
                    translation_only: Some(true),
                });
            }
        }
        if let Some(damage) = self.apply_clipped_root_patch(patch, pose)? {
            return Ok(damage);
        }
        let nested_translation = if self.layout_dirty {
            None
        } else {
            let fonts = &self.fonts;
            self.source_doc
                .as_ref()
                .zip(self.doc.as_ref())
                .zip(self.render_index.as_ref())
                .and_then(|((source, resolved), index)| {
                    let moves = crate::component_updates::nested_drag::translation(source, patch)?;
                    // Authored and derived copies of every patched node must still
                    // be the same materialized instance. A layout rewrite on the
                    // owner cannot be patched as a pure translation.
                    if !patch
                        .nodes
                        .keys()
                        .all(|id| source.nodes.get(id) == resolved.nodes.get(id))
                    {
                        return None;
                    }
                    let damage = crate::dirty_region::resolved_leaf_pose_damage(
                        resolved,
                        &index.parents,
                        &moves,
                        fonts,
                    )?;
                    Some((moves, damage))
                })
        };
        if let Some((moves, damage)) = nested_translation {
            if self.apply_nested_instance_translation(patch, &moves)? {
                return Ok(damage);
            }
        }
        let source = self
            .source_doc
            .as_ref()
            .ok_or("Load document before applying a patch")?;
        let baseline_bytes = self.source_doc_bytes.or_else(|| {
            self.retained_source_size
                .as_ref()
                .and_then(|r| r.bytes_for(source))
        });
        let local = baseline_bytes
            .map(|bytes| patch.apply_local_with_size(source, bytes))
            .transpose()
            .map_err(|e| e.to_string())?
            .flatten();
        let applied = match local {
            Some(applied) => applied,
            None => patch.apply_with_size(source).map_err(|e| e.to_string())?,
        };
        let next = applied.document();
        let keep_pixels = export_metadata_keeps_pixels(source, next, patch);
        if keep_pixels {
            self.commit_export_metadata(applied, patch);
            return Ok(crate::dirty_region::PatchDamage {
                translation_only: None,
                full: false,
                reason: None,
                bounds: None,
                rects: Some(vec![]),
            });
        }
        let retained_paint = self.retainable_paint_changes(patch);
        let retained_reorder = if retained_paint.is_none() {
            self.retainable_child_reorder(source, next, patch)
        } else {
            None
        };
        let material_only = retained_paint
            .as_ref()
            .is_some_and(|(dirty, _)| dirty.is_empty());
        // Proofs of absence let the derivation skip the gates that have nothing
        // to find. They are read from the documents being damaged, so they
        // cannot go stale; the authored scan is narrowed by what the patch installs.
        let mut damage = if material_only {
            // Certify once from resolved placement. The exact material proof
            // preserves geometry, effect support and optical isolation.
            let resolved = self.doc.as_ref().unwrap();
            crate::dirty_region::resolved_material_damage_indexed(
                resolved,
                patch,
                &self.fonts,
                crate::dirty_region::DamageFacts::of_document(resolved),
            )
        } else {
            crate::dirty_region::patch_damage_indexed(
                source,
                next,
                patch,
                &self.fonts,
                crate::dirty_region::DamageFacts::of_document(source).admitting_patch(patch),
            )
        };
        // The proofs must never change an answer: every patch test is a
        // differential test of the certified derivation against the full one.
        #[cfg(test)]
        {
            let full = if material_only {
                crate::dirty_region::resolved_material_damage(
                    self.doc.as_ref().unwrap(),
                    patch,
                    &self.fonts,
                )
            } else {
                crate::dirty_region::patch_damage_with_fonts(source, next, patch, &self.fonts)
            };
            assert_eq!(damage, full, "damage facts changed the patch damage");
        }
        let in_sketch_mask_chain = patch.nodes.iter().any(|(id, node)| {
            self.render_index
                .as_ref()
                .is_some_and(|i| i.in_sketch_mask_chain(id))
                || node.as_ref().is_some_and(|n| {
                    crate::sketch_masks::starts(n) || crate::sketch_fade::active(n)
                })
        });
        if in_sketch_mask_chain && !(damage.full && damage.reason != Some("masked-chain")) {
            // A page-root mask still has no finite container. Glass and other
            // unbounded proofs stay full. A nested chain repaints its owner
            // subtree, including backdrop readers that actually intersect it.
            // The mask projection itself is still rebuilt below.
            let local = (!damage.full)
                .then(|| {
                    let index = self.render_index.as_ref()?;
                    if !crate::sketch_masks::stable_consumer_translation(
                        source,
                        &index.parents,
                        patch,
                    ) {
                        return None;
                    }
                    let (id, moved) = patch.nodes.first_key_value()?;
                    let resolved = self.doc.as_ref()?;
                    if resolved.nodes.get(id)?.transform != source.nodes.get(id)?.transform {
                        return None;
                    }
                    crate::dirty_region::resolved_mask_consumer_damage(
                        resolved,
                        id,
                        moved.as_ref()?.transform,
                        &self.fonts,
                    )
                })
                .flatten();
            damage = local
                .or_else(|| {
                    crate::dirty_region::sketch_mask_range(source, next, patch, &self.fonts)
                })
                .unwrap_or(crate::dirty_region::PatchDamage {
                    full: true,
                    reason: Some("masked-chain"),
                    bounds: None,
                    rects: None,
                    translation_only: None,
                });
        }
        if crate::repeat::has_repeats(source) || crate::repeat::has_repeats(next) {
            let repeat_disjoint = patch.fields.is_empty()
                && !patch.nodes.is_empty()
                && self.render_index.as_ref().is_some_and(|index| {
                    patch.nodes.iter().all(|(id, node)| {
                        node.as_ref().is_some_and(|n| n.repeat.is_none())
                            && Self::repeat_disjoint_node(source, &index.parents, id)
                    })
                })
                && self.doc.as_ref().is_some_and(|resolved| {
                    !resolved
                        .nodes
                        .values()
                        .any(|n| n.repeat_origin.is_some() && n.backdrop_effect().is_some())
                });
            if !repeat_disjoint {
                damage.full = true;
                damage.reason = Some("repeat-derived-scene");
                damage.bounds = None;
                damage.rects = None;
            }
        }
        if !damage.full
            && (crate::spatial::has_spatial(source) || crate::spatial::has_spatial(next))
        {
            let spatial_touched = !patch.fields.is_empty()
                || patch.nodes.iter().any(|(id, node)| {
                    node.as_ref().is_some_and(|n| n.spatial.is_some())
                        || source.nodes.get(id).is_some_and(|n| n.spatial.is_some())
                        || self.render_index.as_ref().is_some_and(|index| {
                            index.parents.ancestors(id).any(|anc| {
                                source.nodes.get(anc).is_some_and(|n| n.spatial.is_some())
                                    || next.nodes.get(anc).is_some_and(|n| n.spatial.is_some())
                            })
                        })
                });
            if spatial_touched {
                damage.full = true;
                damage.reason = Some("spatial-3d");
                damage.bounds = None;
                damage.rects = None;
            }
        }
        if translation
            && !in_sketch_mask_chain
            && !damage.full
            && let Some((native_zoom, display_damage)) = display_damage
            && damage.rects.as_ref().is_some_and(|rects| rects.len() > 2)
            && patch.nodes.len() == 1
            && let Some((id, Some(moved))) = patch.nodes.first_key_value()
            && let (Some(resolved), Some(index)) = (&self.doc, &self.render_index)
        {
            let resolved_moved = source
                .nodes
                .get(id)
                .zip(resolved.nodes.get(id))
                .and_then(|(old, derived)| {
                    Self::resolved_pose_transform(old, moved, derived, false)
                })
                .unwrap_or(moved.transform);
            *display_damage = crate::dirty_region::analytic_display_damage(
                resolved,
                &index.parents,
                id,
                resolved_moved,
                native_zoom,
                &self.fonts,
            );
        }
        // A proven rigid translation does not change local layout, shaped text,
        // resource identity or path topology. Keep those derived products; only
        // device geometry and the damage-dependent tile programs become dirty.
        if translation {
            // This branch can move any retained node, including one in front of
            // the cached pose. Drop the prefix rather than reuse its pixels.
            self.pose_prefix = None;
            self.clear_settled_cuts();
            for (id, node) in &patch.nodes {
                let moved = node.as_ref().expect("validated translation");
                let transform = source
                    .nodes
                    .get(id)
                    .zip(self.doc.as_ref().and_then(|doc| doc.nodes.get(id)))
                    .and_then(|(old, derived)| {
                        Self::resolved_pose_transform(old, moved, derived, false)
                    })
                    .unwrap_or(moved.transform);
                self.doc
                    .as_mut()
                    .unwrap()
                    .nodes
                    .get_mut(id)
                    .unwrap()
                    .transform = transform;
                if let Some(base) = &mut self.text_base {
                    if let Some(node) = base.nodes.get_mut(id) {
                        node.transform = transform;
                    }
                }
            }
            let (next, next_bytes) = applied.into_parts();
            self.source_doc = Some(SharedDocument::from_edit(next));
            self.source_doc_bytes = None;
            self.retained_source_size = Some(RetainedSourceSize::new(
                self.source_doc.as_ref().unwrap(),
                next_bytes,
            ));
            let prior_revision = self.geo_revision;
            self.geo_revision += 1;
            let parents = &self.render_index.as_ref().unwrap().parents;
            if self.source_compile_context.is_none()
                && let Some(cache) = &mut self.world_support
                && cache.revision == prior_revision
                && let Some(support) = Arc::get_mut(&mut cache.index)
            {
                support.invalidate_transforms(
                    self.doc.as_ref().unwrap(),
                    patch.nodes.keys(),
                    parents,
                );
                cache.revision = self.geo_revision;
            }
            if let Some(pcache) = &mut self.page_support {
                pcache.invalidate_nodes(
                    prior_revision,
                    self.geo_revision,
                    patch.nodes.keys(),
                    parents,
                    false,
                );
            }
            if let Some(cache) = &mut self.camera_prepare {
                cache.translated(
                    self.doc.as_ref().unwrap(),
                    patch.nodes.keys().cloned(),
                    self.geo_revision,
                    parents,
                    None,
                );
            }
            let pose_ids: Vec<String> = patch.nodes.keys().cloned().collect();
            self.note_pose_ids(&pose_ids);
            damage.translation_only = Some(true);
        } else if let Some((bounds_dirty, focus_only)) = retained_paint {
            self.pose_prefix = None;
            self.clear_settled_cuts();
            for id in patch.nodes.keys() {
                let node = &next.nodes[id];
                crate::derived_invalidation::apply_paint(
                    self.doc.as_mut().unwrap().nodes.get_mut(id).unwrap(),
                    node,
                );
                if let Some(base) = &mut self.text_base {
                    if let Some(target) = base.nodes.get_mut(id) {
                        crate::derived_invalidation::apply_paint(target, node);
                    }
                }
            }
            let (next, next_bytes) = applied.into_parts();
            self.source_doc = Some(SharedDocument::from_edit(next));
            self.source_doc_bytes = None;
            self.retained_source_size = Some(RetainedSourceSize::new(
                self.source_doc.as_ref().unwrap(),
                next_bytes,
            ));
            let prior_revision = self.geo_revision;
            self.geo_revision += 1;
            let parents = &self.render_index.as_ref().unwrap().parents;
            if focus_only {
                self.camera_residency
                    .retain_zoom_focus(prior_revision, self.geo_revision);
                if let Some(support) = &mut self.world_support
                    && support.revision == prior_revision
                {
                    support.revision = self.geo_revision;
                }
                if let Some(pcache) = &mut self.page_support
                    && pcache.revision == prior_revision
                {
                    pcache.revision = self.geo_revision;
                }
            } else if let Some(pcache) = &mut self.page_support {
                pcache.invalidate_nodes(
                    prior_revision,
                    self.geo_revision,
                    patch.nodes.keys(),
                    parents,
                    true,
                );
            }
            if let Some(cache) = &mut self.camera_prepare {
                if !bounds_dirty.is_empty() {
                    cache.translated(
                        self.doc.as_ref().unwrap(),
                        bounds_dirty.iter().cloned(),
                        self.geo_revision,
                        parents,
                        None,
                    );
                }
                cache.paint_changed(
                    self.geo_revision,
                    self.doc.as_ref().unwrap(),
                    patch.nodes.keys().cloned(),
                    parents,
                    focus_only,
                );
            }
            if bounds_dirty.is_empty() {
                self.cpu_geometry.retag(self.geo_revision);
            } else {
                self.note_pose_ids(&bounds_dirty);
            }
        } else if !damage.full
            && let Some(fragment_ids) = retained_reorder
        {
            self.pose_prefix = None;
            self.clear_settled_cuts();
            if patch.fields.contains_key("pages") {
                self.doc.as_mut().unwrap().pages = next.pages.clone();
                if let Some(base) = &mut self.text_base {
                    base.pages = next.pages.clone();
                }
            }
            for id in patch.nodes.keys() {
                let next_children = next.nodes[id].children.clone();
                self.doc
                    .as_mut()
                    .unwrap()
                    .nodes
                    .get_mut(id)
                    .unwrap()
                    .children = next_children.clone();
                if let Some(base) = &mut self.text_base
                    && let Some(target) = base.nodes.get_mut(id)
                {
                    target.children = next_children;
                }
            }
            let (next, next_bytes) = applied.into_parts();
            self.source_doc = Some(SharedDocument::from_edit(next));
            self.source_doc_bytes = None;
            self.retained_source_size = Some(RetainedSourceSize::new(
                self.source_doc.as_ref().unwrap(),
                next_bytes,
            ));
            let prior_revision = self.geo_revision;
            self.geo_revision += 1;
            if let Some(support) = &mut self.world_support
                && support.revision == prior_revision
            {
                support.index.retire_root_index();
                support.revision = self.geo_revision;
            }
            if let Some(pcache) = &mut self.page_support
                && pcache.revision == prior_revision
            {
                pcache.revision = self.geo_revision;
            }
            let parents = &self.render_index.as_ref().unwrap().parents;
            if let Some(cache) = &mut self.camera_prepare {
                cache.children_reordered(self.geo_revision, fragment_ids.into_iter(), parents);
            }
            self.cpu_geometry.retag(self.geo_revision);
        } else if !damage.full
            && let Some(proof) = pose
        {
            // Leaf certificates decline when any backdrop shares the page, even
            // if the patch damage above is already a finite union. The pose
            // proof still says layout, masks and components do not move, so
            // keep the resolved scene and let the settled tiles repaint only
            // that union. A full install would reshape the whole document
            // again inside every refined tile.
            drop(applied);
            self.apply_retained_pose(proof)?;
            if let Some(bytes) = self.source_doc_bytes.take() {
                self.retained_source_size = Some(RetainedSourceSize::new(
                    self.source_doc.as_ref().unwrap(),
                    bytes,
                ));
            }
        } else {
            let retain_index = crate::render_index::RenderIndex::preserved_by(source, patch);
            self.install_document_policy(DocumentInstall::Patch {
                applied,
                retain_index,
            })?;
        }
        Ok(damage)
    }
    fn commit_export_metadata(
        &mut self,
        applied: crate::editing::AppliedDocument,
        patch: &crate::editing::DocumentPatch,
    ) {
        let schema = applied.document().schema_version;
        let name = applied.document().name.clone();
        let reviews = applied.document().reviews.clone();
        let exports: Vec<_> = patch
            .nodes
            .keys()
            .filter_map(|id| {
                applied
                    .document()
                    .nodes
                    .get(id)
                    .map(|node| (id.clone(), node.export_settings.clone()))
            })
            .collect();
        let touch = |doc: &mut Document| {
            doc.schema_version = schema;
            doc.name = name.clone();
            doc.reviews = reviews.clone();
            for (id, settings) in &exports {
                if let Some(node) = doc.nodes.get_mut(id) {
                    node.export_settings = settings.clone();
                }
            }
        };
        if let Some(doc) = &mut self.doc {
            touch(doc);
        }
        if let Some(doc) = &mut self.text_base {
            touch(doc);
        }
        if let Some(doc) = &mut self.animation_base {
            touch(doc);
        }
        let (next, bytes) = applied.into_parts();
        let source = SharedDocument::from_edit(next);
        self.retained_source_size = Some(RetainedSourceSize::new(&source, bytes));
        self.source_doc_bytes = None;
        self.source_doc = Some(source);
    }
    fn repeat_disjoint_node(
        doc: &Document,
        parents: &crate::render_index::Parents,
        id: &str,
    ) -> bool {
        if doc.nodes.get(id).is_none_or(|n| n.repeat.is_some()) {
            return false;
        }
        if parents
            .ancestors(id)
            .any(|anc| doc.nodes.get(anc).is_none_or(|n| n.repeat.is_some()))
        {
            return false;
        }
        let mut stack = vec![id];
        let mut visited = 0usize;
        while let Some(cur) = stack.pop() {
            visited += 1;
            if visited > 1024 {
                return false;
            }
            let Some(node) = doc.nodes.get(cur) else {
                return false;
            };
            if node.repeat.is_some() {
                return false;
            }
            for child in &node.children {
                stack.push(child.as_str());
            }
        }
        true
    }
    fn has_active_variable_bindings(bindings: &std::collections::BTreeMap<String, String>) -> bool {
        bindings
            .keys()
            .any(|k| crate::design_system::valid_property(k))
    }
    fn retainable_child_reorder(
        &self,
        source: &Document,
        next: &Document,
        patch: &crate::editing::DocumentPatch,
    ) -> Option<Vec<String>> {
        let resolved = self.doc.as_ref()?;
        let index = self.render_index.as_ref()?;
        if index.has_spatial {
            return None;
        }
        if self.layout_dirty
            || self.animation_base.is_some()
            || self.animation_sample.is_some()
            || !source.animations.is_empty()
            || !next.animations.is_empty()
        {
            return None;
        }
        if patch.fields.len() == 1 && patch.fields.contains_key("pages") && patch.nodes.is_empty() {
            if index.has_repeats {
                return None;
            }
            if source.pages.len() != next.pages.len() {
                return None;
            }
            let mut displaced_roots = Vec::new();
            for ((bp, ap), rp) in source.pages.iter().zip(&next.pages).zip(&resolved.pages) {
                if bp.id != ap.id
                    || bp.name != ap.name
                    || bp.background != ap.background
                    || bp.children != rp.children
                {
                    return None;
                }
                if bp.children == ap.children {
                    continue;
                }
                let displaced = crate::dirty_region::displaced_child_permutation_ids(
                    &bp.children,
                    &ap.children,
                )?;
                if displaced.is_empty()
                    || bp.children.iter().any(|cid| {
                        source.nodes.get(cid).is_none_or(|n| {
                            n.mask || n.mask_chain.is_some() || crate::sketch_fade::active(n)
                        })
                    })
                {
                    return None;
                }
                displaced_roots.extend(displaced);
            }
            return (!displaced_roots.is_empty()).then_some(displaced_roots);
        }
        if !patch.fields.is_empty() || patch.nodes.len() != 1 {
            return None;
        }
        let (parent_id, next_node) = patch.nodes.first_key_value()?;
        let next_node = next_node.as_ref()?;
        let old_node = source.nodes.get(parent_id)?;
        let derived_parent = resolved.nodes.get(parent_id)?;
        if index.has_repeats
            && (derived_parent.repeat_origin.is_some()
                || !Self::repeat_disjoint_node(source, &index.parents, parent_id))
        {
            return None;
        }
        if index.in_sketch_mask_chain(parent_id) || old_node.children != derived_parent.children {
            return None;
        }
        if old_node
            .layout
            .as_ref()
            .is_some_and(|l| l.mode != crate::layout::Flow::None)
            || next_node
                .layout
                .as_ref()
                .is_some_and(|l| l.mode != crate::layout::Flow::None)
            || crate::sketch_smart_layout::has_model(source, old_node)
            || crate::sketch_smart_layout::has_model(next, next_node)
            || old_node.boolean_operation.is_some()
            || old_node.component.is_some()
            || old_node.component_set
            || old_node.instance.is_some()
            || old_node.instance_origin.is_some()
        {
            return None;
        }
        for anc in index.parents.ancestors(parent_id) {
            let anc_node = source.nodes.get(anc)?;
            if anc_node.component.is_some()
                || anc_node.component_set
                || anc_node.boolean_operation.is_some()
            {
                return None;
            }
        }
        let displaced = crate::dirty_region::displaced_child_permutation_ids(
            &old_node.children,
            &next_node.children,
        )?;
        if displaced.is_empty()
            || displaced.iter().any(|cid| {
                index.in_sketch_mask_chain(cid)
                    || source.nodes.get(cid).is_none_or(|n| {
                        n.mask
                            || n.mask_chain.is_some()
                            || crate::sketch_masks::starts(n)
                            || crate::sketch_fade::active(n)
                    })
            })
        {
            return None;
        }
        let mut probe = old_node.clone();
        probe.children = next_node.children.clone();
        if &probe != next_node {
            return None;
        }
        Some(vec![parent_id.clone()])
    }
    fn retainable_paint_changes(
        &self,
        patch: &crate::editing::DocumentPatch,
    ) -> Option<(Vec<String>, bool)> {
        let source = self.source_doc.as_ref()?;
        let resolved = self.doc.as_ref()?;
        let index = self.render_index.as_ref()?;
        if index.has_repeats || index.has_spatial {
            return None;
        }
        if self.layout_dirty
            || self.animation_base.is_some()
            || self.animation_sample.is_some()
            || !source.animations.is_empty()
            || !patch.fields.is_empty()
            || patch.nodes.is_empty()
        {
            return None;
        }
        let mut bounds = Vec::new();
        let mut focus_only = true;
        for (id, next) in &patch.nodes {
            if index.in_sketch_mask_chain(id) {
                return None;
            }
            let (old, next) = (source.nodes.get(id)?, next.as_ref()?);
            let derived = resolved.nodes.get(id)?;
            // Shared styles/bindings are rejected below. Font-source metadata
            // elsewhere in a real imported document must not disable this
            // local proof. Check the actual material before retaining it.
            if derived.fills != old.fills
                || derived.opacity != old.opacity
                || derived.effects != old.effects
                || derived.strokes != old.strokes
            {
                return None;
            }
            let change = crate::derived_invalidation::paint_change(old, next)?;
            let edited_id = id.as_str();
            for id in std::iter::once(edited_id).chain(index.parents.ancestors(edited_id)) {
                let node = source.nodes.get(id)?;
                if Self::has_active_variable_bindings(&node.bindings)
                    || (id == edited_id
                        && (node.bindings.contains_key("sketchSourceGradients")
                            || node.bindings.contains_key("sketchSourceBlur")))
                    || !node.style_refs.is_empty()
                    || !node.variable_modes.is_empty()
                    || node.component.is_some()
                    || node.component_set
                    || node.instance.is_some()
                    || node.instance_origin.is_some()
                    || node.component_key.is_some()
                    || node.boolean_operation.is_some()
                {
                    return None;
                }
            }
            if change == crate::derived_invalidation::PaintChange::Bounds {
                bounds.push(id.clone());
            }
            focus_only &= change == crate::derived_invalidation::PaintChange::ZoomFocus;
        }
        Some((bounds, focus_only))
    }
    /// Shared interaction-lane validation. `affine` admits linear-part changes
    /// (rotation/scale): the moved subtree's prepared entries and aggregate
    /// ancestor bounds are always rebuilt, so only translation-specific cache
    /// retention (camera metadata) differs, which the caller invalidates.
    fn inert_boolean_pose(&self, patch: &crate::editing::DocumentPatch) -> bool {
        if patch.nodes.len() != 1
            || !patch.fields.is_empty()
            || self.source_compile_context.is_some()
        {
            return false;
        }
        let (id, next) = patch.nodes.first_key_value().unwrap();
        let (Some(next), Some(index), Some(resolved)) = (next, &self.render_index, &self.doc)
        else {
            return false;
        };
        let Some(parent) = index.parents.ancestors(id).next() else {
            return false;
        };
        resolved
            .nodes
            .get(parent)
            .is_some_and(|n| n.boolean_operation.is_some())
            && self.can_retain_pose(patch, true, true)
            && crate::curve_boolean::operand_keeps_outline(resolved, parent, id, next.transform)
    }
    fn can_retain_interaction(&self, patch: &crate::editing::DocumentPatch, affine: bool) -> bool {
        self.can_retain_pose(patch, affine, false)
    }
    /// Exact resolved transform for a retained node pose. Ordinary nodes keep
    /// authored size and transform untouched. A rigidly translated standalone
    /// `Hug` text leaf retains its measured intrinsic size and reproduces the
    /// exact IEEE-754 horizontal anchor shift from `layout.rs::resize` when the
    /// same formula reproduces `derived.transform` from `old.transform`.
    fn resolved_pose_transform(
        old: &Node,
        next: &Node,
        derived: &Node,
        affine: bool,
    ) -> Option<Transform> {
        let same_bits =
            |a: &[f64], b: &[f64]| a.iter().zip(b).all(|(x, y)| x.to_bits() == y.to_bits());
        let changes_linear = old.transform.0[..4] != next.transform.0[..4];
        if !affine && changes_linear {
            return None;
        }
        if derived.transform == old.transform
            && next.width.to_bits() == derived.width.to_bits()
            && next.height.to_bits() == derived.height.to_bits()
        {
            return Some(next.transform);
        }
        if !same_bits(&old.transform.0[..4], &next.transform.0[..4])
            || old.kind != "text"
            || !old.children.is_empty()
            || !same_bits(&derived.transform.0[..4], &old.transform.0[..4])
            || old
                .layout
                .as_ref()
                .is_some_and(|l| l.mode != crate::layout::Flow::None)
            || old.text_path.is_some()
            || old.board.is_some()
        {
            return None;
        }
        let sizing = old.sizing.as_ref()?;
        if (sizing.width != crate::layout::SizeMode::Hug
            && sizing.height != crate::layout::SizeMode::Hug)
            || matches!(
                sizing.width,
                crate::layout::SizeMode::Fill | crate::layout::SizeMode::Relative
            )
            || matches!(
                sizing.height,
                crate::layout::SizeMode::Fill | crate::layout::SizeMode::Relative
            )
        {
            return None;
        }
        if derived.sizing != old.sizing
            || derived.constraints != old.constraints
            || derived.text != old.text
            || derived.text_style != old.text_style
            || derived.font_size.to_bits() != old.font_size.to_bits()
            || !derived.width.is_finite()
            || derived.width <= 0.
            || !derived.height.is_finite()
            || derived.height <= 0.
        {
            return None;
        }
        let s = old.sizing_value();
        if derived.width.to_bits() != derived.width.clamp(s.min_width, s.max_width).to_bits()
            || derived.height.to_bits()
                != derived.height.clamp(s.min_height, s.max_height).to_bits()
        {
            return None;
        }
        let w0 = old.width.clamp(s.min_width, s.max_width);
        let anchor = crate::layout::text_anchor_factor(old);
        let shift0 = if s.width == crate::layout::SizeMode::Hug {
            (old.width - w0) * anchor
        } else {
            0.
        };
        let shift1 = if s.width == crate::layout::SizeMode::Hug {
            (w0 - derived.width) * anchor
        } else {
            0.
        };
        let apply_shifts = |mut t: Transform| {
            if shift0 != 0. {
                t.0[4] += t.0[0] * shift0;
                t.0[5] += t.0[1] * shift0;
            }
            if shift1 != 0. {
                t.0[4] += t.0[0] * shift1;
                t.0[5] += t.0[1] * shift1;
            }
            t
        };
        let witness = apply_shifts(old.transform);
        if !same_bits(&witness.0, &derived.transform.0) {
            return None;
        }
        let resolved_next = apply_shifts(next.transform);
        if !resolved_next.0.iter().all(|v| v.is_finite()) {
            return None;
        }
        Some(resolved_next)
    }
    fn can_retain_pose(
        &self,
        patch: &crate::editing::DocumentPatch,
        affine: bool,
        checked_boolean: bool,
    ) -> bool {
        let (Some(source), Some(resolved)) = (&self.source_doc, &self.doc) else {
            return false;
        };
        let Some(index) = &self.render_index else {
            return false;
        };
        if index.has_spatial {
            return false;
        }
        if index.has_repeats
            && !patch.nodes.iter().all(|(id, next)| {
                next.as_ref().is_some_and(|n| n.repeat.is_none())
                    && resolved
                        .nodes
                        .get(id)
                        .is_some_and(|d| d.repeat_origin.is_none())
                    && Self::repeat_disjoint_node(source, &index.parents, id)
            })
        {
            return false;
        }
        if self.layout_dirty
            || self.animation_base.is_some()
            || self.animation_sample.is_some()
            || !source.animations.is_empty()
            || !patch.fields.is_empty()
            || patch.nodes.is_empty()
            || index.has_connectors
            || index.has_instance_slots
        {
            return false;
        }
        let parents = &index.parents;
        patch.nodes.iter().all(|(id, next)| {
            let (Some(old), Some(next), Some(derived)) =
                (source.nodes.get(id), next, resolved.nodes.get(id))
            else {
                return false;
            };
            let changes_linear_transform = old.transform.0[..4] != next.transform.0[..4];
            if index.in_sketch_mask_chain(id)
                && !crate::sketch_masks::stable_consumer_translation(source, parents, patch)
                && !crate::sketch_masks::stable_mask_owner_pose(
                    source,
                    resolved,
                    parents,
                    &index.sketch_mask_owners,
                    id,
                )
                && (patch.nodes.len() != 1
                    || !crate::sketch_masks::stable_bitmap_pose(
                        source,
                        resolved,
                        parents,
                        id,
                        affine && changes_linear_transform,
                    ))
            {
                return false;
            }
            let Some(resolved_transform) =
                Self::resolved_pose_transform(old, next, derived, affine)
            else {
                return false;
            };
            let hug_text_resolved = next.width.to_bits() != derived.width.to_bits()
                || next.height.to_bits() != derived.height.to_bits()
                || resolved_transform
                    .0
                    .iter()
                    .zip(next.transform.0)
                    .any(|(a, b)| a.to_bits() != b.to_bits());
            let mut translated = old.clone();
            translated.transform = next.transform;
            if translated != *next {
                return false;
            }
            for id in std::iter::once(id.as_str()).chain(parents.ancestors(id)) {
                let node = &source.nodes[id];
                // A boolean group's resolved outline lives in its local space and
                // its children are not painted separately. Translating that group
                // keeps the outline and the stroke-owner cache. An ancestor
                // boolean still has to be solved again, and checked_boolean is
                // the separate operand-outline proof.
                let ancestor_boolean = id != old.id.as_str() && node.boolean_operation.is_some();
                // A top-level instance is a placement. Its generated children
                // stay in the resolved scene and move with this transform.
                // Full component resolution rebuilds those children
                // identically, so the drag does not re-instantiate them.
                // Generated layers, slots, definitions, and component keys
                // still take the resolver.
                let top_level_instance = id == old.id
                    && node
                        .instance
                        .as_ref()
                        .is_some_and(|spec| spec.slot_contents.is_empty())
                    && node.instance_origin.is_none()
                    && node.component.is_none()
                    && !node.component_set
                    && node.component_key.is_none()
                    && node.style_refs.is_empty()
                    && node.boolean_operation.is_none()
                    && node.repeat.is_none()
                    && node.connector.is_none();
                let derived = &resolved.nodes[id];
                let boolean_size_mismatch = node.boolean_operation.is_some()
                    && (node.width.to_bits() != derived.width.to_bits()
                        || node.height.to_bits() != derived.height.to_bits());
                if node.component.is_some()
                    || node.component_set
                    || node.instance_origin.is_some()
                    || node.component_key.is_some()
                    || (node.instance.is_some() && !top_level_instance)
                    || (!checked_boolean && ancestor_boolean)
                    || boolean_size_mismatch
                {
                    return false;
                }
                // Descendant local layout survives rigid movement. An ancestor
                // flow/hug layout can reposition siblings and must resolve normally.
                if id != old.id
                    && (node
                        .layout
                        .as_ref()
                        .is_some_and(|l| l.mode != crate::layout::Flow::None)
                        || node.sizing.as_ref().is_some_and(|s| {
                            s.width == crate::layout::SizeMode::Hug
                                || s.height == crate::layout::SizeMode::Hug
                        })
                        || (hug_text_resolved
                            && crate::sketch_smart_layout::has_model(source, node)))
                {
                    return false;
                }
                let parent = parents
                    .ancestors(id)
                    .next()
                    .and_then(|id| resolved.nodes.get(id));
                let is_page_root = index.page_roots.contains(id);
                if id == old.id {
                    let mut candidate = next.clone();
                    candidate.width = derived.width;
                    candidate.height = derived.height;
                    candidate.transform = resolved_transform;
                    if !crate::layout::pose_constraint_fixed(&candidate, parent, is_page_root) {
                        return false;
                    }
                } else {
                    if node.width.to_bits() != derived.width.to_bits()
                        || node.height.to_bits() != derived.height.to_bits()
                        || node
                            .transform
                            .0
                            .iter()
                            .zip(derived.transform.0)
                            .any(|(a, b)| a.to_bits() != b.to_bits())
                        || !crate::layout::pose_constraint_fixed(node, parent, is_page_root)
                    {
                        return false;
                    }
                }
            }
            true
        })
    }
    /// Interaction-lane transforms for live pointer poses: keep authoritative
    /// local geometry and recompile device coverage at the new sample phase.
    /// No document-table clone or conservative damage walk is needed; the
    /// settled lane computes damage when the actual edit is committed.
    /// Translations retain every translation-safe cache; affine edits rotate
    /// or scale the moved subtree and additionally rebuild the camera metadata
    /// summary (device-space effect margins can change). Validate all nodes
    /// atomically.
    /// Local old/new support for a pose that has not been applied yet.
    /// `None` means the dependency proof did not close; callers keep a full redraw.
    pub fn interaction_pose_damage(
        &self,
        transforms: &std::collections::BTreeMap<String, Transform>,
    ) -> Result<Option<crate::dirty_region::PatchDamage>, String> {
        if transforms.is_empty() || transforms.len() > 256 {
            return Err("Invalid interaction transform count".into());
        }
        for transform in transforms.values() {
            if !transform.0.iter().all(|value| value.is_finite()) {
                return Err("Non-finite interaction transform".into());
            }
        }
        let (Some(doc), Some(index)) = (&self.doc, &self.render_index) else {
            return Ok(None);
        };
        let resolved_transforms: std::collections::BTreeMap<_, _> = transforms
            .iter()
            .map(|(id, transform)| {
                let resolved = self
                    .source_doc
                    .as_ref()
                    .and_then(|source| source.nodes.get(id).zip(doc.nodes.get(id)))
                    .and_then(|(old, derived)| {
                        let mut next = old.clone();
                        next.transform = *transform;
                        Self::resolved_pose_transform(old, &next, derived, true)
                    })
                    .unwrap_or(*transform);
                (id.clone(), resolved)
            })
            .collect();
        Ok(crate::dirty_region::resolved_leaf_pose_damage(
            doc,
            &index.parents,
            &resolved_transforms,
            &self.fonts,
        ))
    }
    pub fn apply_interaction_transforms(
        &mut self,
        transforms: &std::collections::BTreeMap<String, Transform>,
    ) -> Result<bool, String> {
        if transforms.is_empty() || transforms.len() > 256 {
            return Err("Invalid interaction transform count".into());
        }
        let source = self
            .source_doc
            .as_ref()
            .ok_or("Load document before interaction")?;
        let affine = transforms.iter().any(|(id, transform)| {
            source
                .nodes
                .get(id)
                .map(|old| old.transform.0[..4] != transform.0[..4])
                .unwrap_or(true)
        });
        let mut nodes = std::collections::BTreeMap::new();
        for (id, transform) in transforms {
            let mut node = source
                .nodes
                .get(id)
                .ok_or("Unknown interaction node")?
                .clone();
            if !transform.0.iter().all(|v| v.is_finite()) {
                return Err("Non-finite interaction transform".into());
            }
            node.transform = *transform;
            nodes.insert(id.clone(), Some(node));
        }
        let patch = crate::editing::DocumentPatch {
            nodes,
            fields: Default::default(),
        };
        let proof = self.retained_pose(&patch, affine).or_else(|| {
            self.inert_boolean_pose(&patch).then_some(RetainedPose {
                patch: &patch,
                revision: self.geo_revision,
                affine,
            })
        });
        let Some(proof) = proof else {
            return Ok(false);
        };
        self.apply_retained_pose(proof)
    }
    fn retained_pose<'a>(
        &self,
        patch: &'a crate::editing::DocumentPatch,
        allow_affine: bool,
    ) -> Option<RetainedPose<'a>> {
        if !self.can_retain_interaction(patch, allow_affine) {
            return None;
        }
        let source = self.source_doc.as_ref()?;
        let affine = patch.nodes.iter().any(|(id, next)| {
            source.nodes[id].transform.0[..4] != next.as_ref().unwrap().transform.0[..4]
        });
        Some(RetainedPose {
            patch,
            revision: self.geo_revision,
            affine,
        })
    }
    fn apply_retained_pose(&mut self, proof: RetainedPose<'_>) -> Result<bool, String> {
        if proof.revision != self.geo_revision {
            return Err("Pose proof no longer matches the document".into());
        }
        let patch = proof.patch;
        let affine = proof.affine;
        let source = self
            .source_doc
            .as_ref()
            .ok_or("Load document before interaction")?;
        let transforms: std::collections::BTreeMap<_, _> = patch
            .nodes
            .iter()
            .map(|(id, next)| (id.clone(), next.as_ref().unwrap().transform))
            .collect();
        let resolved_transforms: std::collections::BTreeMap<_, _> = patch
            .nodes
            .iter()
            .map(|(id, next)| {
                let next = next.as_ref().unwrap();
                let resolved = self
                    .doc
                    .as_ref()
                    .and_then(|doc| doc.nodes.get(id))
                    .and_then(|derived| {
                        Self::resolved_pose_transform(&source.nodes[id], next, derived, affine)
                    })
                    .unwrap_or(next.transform);
                (id.clone(), resolved)
            })
            .collect();
        source.validate_nodes(
            patch
                .nodes
                .iter()
                .map(|(id, node)| (id, node.as_ref().unwrap())),
        )?;
        // The full apply already counted this exact, still-unchanged source.
        // Capacity is pinned for the process; keep node validation before this
        // point and the final adjusted-size admission below exactly as before.
        // Do not take the receipt until success: rejection must preserve it.
        let mut bytes = match self.source_doc_bytes.or_else(|| {
            self.retained_source_size
                .as_ref()
                .and_then(|receipt| receipt.bytes_for(source))
        }) {
            Some(bytes) => bytes,
            None => crate::editing::serialized_document_size(source).map_err(|e| e.to_string())?,
        };
        for (id, next) in &patch.nodes {
            // Only the always-serialized transform changes in this validated
            // lane; every other byte of the node is identical.
            bytes = bytes
                - crate::editing::serialized_size(&source.nodes[id].transform)
                    .map_err(|e| e.to_string())?
                + crate::editing::serialized_size(&next.as_ref().unwrap().transform)
                    .map_err(|e| e.to_string())?;
        }
        crate::capacity::check_document_bytes(bytes)?;
        // Pointer-up can repeat the exact last accepted pose. Keep all
        // validation/admission above, but do not detach snapshots, advance
        // geometry lineage or invalidate exact programs for an unchanged
        // authored AND resolved transform. Signed zero remains significant.
        let same = |a: &Transform, b: &Transform| {
            a.0.iter().zip(b.0).all(|(a, b)| a.to_bits() == b.to_bits())
        };
        if transforms.iter().all(|(id, transform)| {
            let resolved = &resolved_transforms[id];
            same(&source.nodes[id].transform, transform)
                && self
                    .doc
                    .as_ref()
                    .and_then(|doc| doc.nodes.get(id))
                    .is_some_and(|n| same(&n.transform, resolved))
                && self
                    .text_base
                    .as_ref()
                    .and_then(|doc| doc.nodes.get(id))
                    .is_none_or(|n| same(&n.transform, resolved))
        }) {
            return Ok(true);
        }
        let index = self.render_index.as_ref().unwrap();
        // A retained masked bitmap also dirties its private clip group.
        // Ordinary poses continue to borrow the authored parent index.
        let resolved_parents = transforms
            .keys()
            .any(|id| index.in_sketch_mask_chain(id))
            .then(|| crate::render_index::Parents::new(self.doc.as_ref().unwrap()));
        let parents = resolved_parents.as_ref().unwrap_or(&index.parents);
        let shifted_resolved = transforms
            .iter()
            .any(|(id, t)| !same(t, &resolved_transforms[id]));
        let device_shift = if affine || shifted_resolved {
            None
        } else {
            integer_page_root_device_shift(
                self.source_doc.as_ref().unwrap(),
                &transforms,
                &index.page_roots,
                self.camera_prepare.as_ref().map(|cache| cache.key.2.2),
            )
        };
        // All fallible checks have completed. Release the Weak receipt before
        // mutating so a sole owner need not detach only because of this cache.
        self.retained_source_size = None;
        // A complete native source may have been loaded without an editing
        // size receipt. Its first admitted pose now establishes one.
        let source = self.source_doc.as_mut().unwrap();
        source.nodes.share();
        for (id, transform) in &transforms {
            let resolved = resolved_transforms[id];
            source.nodes.get_mut(id).unwrap().transform = *transform;
            self.doc
                .as_mut()
                .unwrap()
                .nodes
                .get_mut(id)
                .unwrap()
                .transform = resolved;
            if let Some(node) = self
                .text_base
                .as_mut()
                .and_then(|doc| doc.nodes.get_mut(id))
            {
                node.transform = resolved;
            }
        }
        self.source_doc_bytes = Some(bytes);
        let previous_revision = self.geo_revision;
        self.geo_revision += 1;
        self.interaction_transform_revision = Some((
            previous_revision,
            self.geo_revision,
            transforms.keys().cloned().collect(),
        ));
        // The pose proof preserves effect topology and page predicates.
        // Affine poses still invalidate camera metadata below: the sparse
        // margin walk will compose the new resolved matrices in tree order.
        // Shared world bounds must remain immutable for the old snapshot.
        if self.source_compile_context.is_none()
            && let Some(cache) = &mut self.world_support
            && cache.revision == previous_revision
            && let Some(support) = Arc::get_mut(&mut cache.index)
        {
            support.invalidate_transforms(self.doc.as_ref().unwrap(), transforms.keys(), parents);
            cache.revision = self.geo_revision;
        }
        if let Some(pcache) = &mut self.page_support {
            pcache.invalidate_nodes(
                previous_revision,
                self.geo_revision,
                transforms.keys(),
                parents,
                false,
            );
        }
        if let Some(cache) = &mut self.camera_prepare {
            if affine {
                cache.transformed(
                    self.doc.as_ref().unwrap(),
                    transforms.keys().cloned(),
                    self.geo_revision,
                    parents,
                );
            } else {
                cache.translated(
                    self.doc.as_ref().unwrap(),
                    transforms.keys().cloned(),
                    self.geo_revision,
                    parents,
                    device_shift,
                );
            }
        }
        let pose_ids: Vec<String> = transforms.keys().cloned().collect();
        // The private clip group is an ancestor in the resolved tree only.
        let dirty =
            crate::pose_geometry::dirty_pose(self.doc.as_ref().unwrap(), &pose_ids, parents);
        self.cpu_geometry.apply_removal(dirty, self.geo_revision);
        self.note_pose_prefix(patch);
        Ok(true)
    }
    /// A single rigid pose can keep the analytic pixels painted before that
    /// node. Masks, repeats, glass and zoom blur stay on the full child walk.
    fn note_pose_prefix(&mut self, patch: &crate::editing::DocumentPatch) {
        let Some((parent, edited, index)) = self.pose_cut(patch) else {
            self.pose_prefix = None;
            self.clear_settled_cuts();
            return;
        };
        if let Some(existing) = &self.pose_prefix {
            if existing.parent == parent && existing.edited == edited && existing.index == index {
                return;
            }
        }
        self.retain_settled_cuts(&parent, index);
        self.pose_prefix = Some(PosePrefix {
            parent,
            edited,
            index,
            entries: Vec::new(),
            bytes: 0,
        });
    }
    fn pose_cut(&self, patch: &crate::editing::DocumentPatch) -> Option<(String, String, usize)> {
        if patch.nodes.len() != 1 {
            return None;
        }
        let (edited, next) = patch.nodes.iter().next()?;
        if next.is_none() {
            return None;
        }
        let doc = self.doc.as_ref()?;
        let index = self.render_index.as_ref()?;
        if index.has_repeats
            || index.has_instance_slots
            || index.has_connectors
            || index.in_sketch_mask_chain(edited)
        {
            return None;
        }
        let node = doc.nodes.get(edited)?;
        if node.mask
            || node.boolean_operation.is_some()
            || node.repeat.is_some()
            || node.instance.is_some()
        {
            return None;
        }
        let parent = index.parents.ancestors(edited).next()?.to_owned();
        if index.sketch_mask_owners.contains(&parent)
            || self.source_doc.as_ref()?.nodes.get(&parent).is_none()
        {
            return None;
        }
        let parent_node = doc.nodes.get(&parent)?;
        if parent_node.mask
            || parent_node.passes_backdrop()
            || parent_node.backdrop_effect().is_some()
            || parent_node.boolean_operation.is_some()
            || parent_node.repeat.is_some()
            || parent_node.instance.is_some()
            || doc.mask_child(parent_node).is_some()
            || parent_node.effects.iter().any(|effect| {
                effect.visible && matches!(effect.kind.as_str(), "glass" | "zoom-blur")
            })
        {
            return None;
        }
        let child_index = parent_node
            .render_children()
            .iter()
            .position(|id| id == edited)?;
        if child_index == 0 {
            return None;
        }
        Some((parent, edited.clone(), child_index))
    }
    /// Keep a nested instance's materialized subtree when a drag only translates
    /// it. The owner records the same transform override; variant id, property
    /// values and every other override stay on the authoritative resolver.
    fn apply_nested_instance_translation(
        &mut self,
        patch: &crate::editing::DocumentPatch,
        moves: &std::collections::BTreeMap<String, Transform>,
    ) -> Result<bool, String> {
        let source = self
            .source_doc
            .as_ref()
            .ok_or("Load document before interaction")?;
        source.validate_nodes(
            patch
                .nodes
                .iter()
                .map(|(id, node)| (id, node.as_ref().unwrap())),
        )?;
        let mut bytes = match self.source_doc_bytes.or_else(|| {
            self.retained_source_size
                .as_ref()
                .and_then(|receipt| receipt.bytes_for(source))
        }) {
            Some(bytes) => bytes,
            None => crate::editing::serialized_document_size(source).map_err(|e| e.to_string())?,
        };
        for (id, next) in &patch.nodes {
            let old = &source.nodes[id];
            let next = next.as_ref().unwrap();
            if old.transform != next.transform {
                bytes = bytes
                    - crate::editing::serialized_size(&old.transform).map_err(|e| e.to_string())?
                    + crate::editing::serialized_size(&next.transform)
                        .map_err(|e| e.to_string())?;
            }
            if old.instance != next.instance {
                bytes = bytes
                    - crate::editing::serialized_size(&old.instance).map_err(|e| e.to_string())?
                    + crate::editing::serialized_size(&next.instance).map_err(|e| e.to_string())?;
            }
        }
        crate::capacity::check_document_bytes(bytes)?;
        #[cfg(test)]
        crate::component_updates::nested_drag::FAST_REDRAW
            .with(|count| count.set(count.get().saturating_add(1)));
        self.retained_source_size = None;
        self.pose_prefix = None;
        self.clear_settled_cuts();
        {
            let source = self.source_doc.as_mut().unwrap();
            source.nodes.share();
            for (id, next) in &patch.nodes {
                let next = next.as_ref().unwrap();
                let node = source.nodes.get_mut(id).unwrap();
                node.transform = next.transform;
                node.instance.clone_from(&next.instance);
            }
        }
        for (id, next) in &patch.nodes {
            let next = next.as_ref().unwrap();
            let node = self.doc.as_mut().unwrap().nodes.get_mut(id).unwrap();
            node.transform = next.transform;
            node.instance.clone_from(&next.instance);
            if let Some(node) = self
                .text_base
                .as_mut()
                .and_then(|doc| doc.nodes.get_mut(id))
            {
                node.transform = next.transform;
                node.instance.clone_from(&next.instance);
            }
        }
        self.source_doc_bytes = Some(bytes);
        let previous_revision = self.geo_revision;
        self.geo_revision += 1;
        self.interaction_transform_revision = Some((
            previous_revision,
            self.geo_revision,
            moves.keys().cloned().collect(),
        ));
        let parents = &self.render_index.as_ref().unwrap().parents;
        if self.source_compile_context.is_none()
            && let Some(cache) = &mut self.world_support
            && cache.revision == previous_revision
            && let Some(support) = Arc::get_mut(&mut cache.index)
        {
            support.invalidate_transforms(self.doc.as_ref().unwrap(), moves.keys(), parents);
            cache.revision = self.geo_revision;
        }
        if let Some(pcache) = &mut self.page_support {
            pcache.invalidate_nodes(
                previous_revision,
                self.geo_revision,
                moves.keys(),
                parents,
                false,
            );
        }
        if let Some(cache) = &mut self.camera_prepare {
            cache.translated(
                self.doc.as_ref().unwrap(),
                moves.keys().cloned(),
                self.geo_revision,
                parents,
                None,
            );
        }
        let pose_ids: Vec<String> = moves.keys().cloned().collect();
        self.note_pose_ids(&pose_ids);
        Ok(true)
    }
    #[cfg(test)]
    fn apply_clipped_root_translation(
        &mut self,
        patch: &crate::editing::DocumentPatch,
        retain_pose: bool,
    ) -> Result<Option<crate::dirty_region::PatchDamage>, String> {
        if !retain_pose {
            return Ok(None);
        }
        let pose = self.retained_pose(patch, false);
        self.apply_clipped_root_patch(patch, pose)
    }
    fn apply_clipped_root_patch(
        &mut self,
        patch: &crate::editing::DocumentPatch,
        pose: Option<RetainedPose<'_>>,
    ) -> Result<Option<crate::dirty_region::PatchDamage>, String> {
        if !patch.fields.is_empty()
            || patch.nodes.is_empty()
            || patch.nodes.len() > 16
            || (self.layout_dirty && !self.layout_noop_verified)
            || self.animation_base.is_some()
            || self.animation_sample.is_some()
        {
            return Ok(None);
        }
        let (Some(source), Some(resolved), Some(index)) =
            (&self.source_doc, &self.doc, &self.render_index)
        else {
            return Ok(None);
        };
        let Some(mut bytes) = self.source_doc_bytes else {
            return Ok(None);
        };
        if !source.animations.is_empty()
            || index.has_repeats
            || index.has_connectors
            || index.has_instance_slots
            || !index.sketch_mask_owners.is_empty()
            || index.has_spatial
        {
            return Ok(None);
        }
        if !patch
            .nodes
            .keys()
            .all(|id| index.page_roots.contains(id) && !index.in_sketch_mask_chain(id))
        {
            return Ok(None);
        }
        let clipped_box_frame = |node: &crate::scene::Node| {
            node.kind == "frame"
                && node.clip
                && !node.mask
                && node.network.is_none()
                && node.vector_geometry.is_none()
                && node.derived_path.is_none()
                && node.path_offset == 0.
                && node.vector_brush.is_none()
                && node.dynamic_stroke.is_none()
                && !crate::individual_stroke::node_has_visible_stroke(node)
                && node
                    .effects
                    .iter()
                    .all(|effect| !effect.visible || effect.kind == "background-blur")
        };
        let mut all_identical = true;
        for (id, next_opt) in &patch.nodes {
            let Some(next) = next_opt.as_ref() else {
                return Ok(None);
            };
            let (Some(authored), Some(res_node)) = (source.nodes.get(id), resolved.nodes.get(id))
            else {
                return Ok(None);
            };
            if authored.width.to_bits() != res_node.width.to_bits()
                || authored.height.to_bits() != res_node.height.to_bits()
                || authored
                    .transform
                    .0
                    .iter()
                    .zip(res_node.transform.0)
                    .any(|(a, b)| a.to_bits() != b.to_bits())
                || authored.children != res_node.children
                || res_node.derived_text_paint
            {
                return Ok(None);
            }
            if !clipped_box_frame(authored) || !clipped_box_frame(next) {
                return Ok(None);
            }
            if authored != next {
                all_identical = false;
            }
            if pose.is_none() {
                let mut probe = authored.clone();
                probe.width = next.width;
                probe.height = next.height;
                probe.transform = next.transform;
                if &probe != next {
                    return Ok(None);
                }
                if next.graphic
                    || next.component.is_some()
                    || next.component_set
                    || next.component_key.is_some()
                    || next.instance.is_some()
                    || next.instance_origin.is_some()
                    || next.boolean_operation.is_some()
                    || next.connector.is_some()
                    || next.repeat.is_some()
                    || next.text_path.is_some()
                    || next.board.is_some()
                    || Self::has_active_variable_bindings(&next.bindings)
                    || next.bindings.keys().any(|k| {
                        matches!(
                            k.as_str(),
                            "sketchLegacyConstraints"
                                | "sketchFixedUnpinnedAxes"
                                | "sketchModernLayout"
                                | "sketchSourceTransform"
                        )
                    })
                    || !next.style_refs.is_empty()
                    || !next.variable_modes.is_empty()
                    || next
                        .layout
                        .as_ref()
                        .is_some_and(|l| l.mode != crate::layout::Flow::None)
                    || crate::sketch_smart_layout::has_model(source, next)
                {
                    return Ok(None);
                }
                let s = next.sizing_value();
                if s.width != crate::layout::SizeMode::Fixed
                    || s.height != crate::layout::SizeMode::Fixed
                    || !next.width.is_finite()
                    || !next.height.is_finite()
                    || !(0.01..=1e7).contains(&next.width)
                    || !(0.01..=1e7).contains(&next.height)
                    || next.width.clamp(s.min_width, s.max_width).to_bits() != next.width.to_bits()
                    || next.height.clamp(s.min_height, s.max_height).to_bits()
                        != next.height.to_bits()
                {
                    return Ok(None);
                }
                for cid in &next.children {
                    let Some(child) = resolved.nodes.get(cid) else {
                        return Ok(None);
                    };
                    if child.constraints.is_some()
                        || child
                            .sizing
                            .as_ref()
                            .is_some_and(crate::layout::Sizing::has_relative_sizing)
                    {
                        return Ok(None);
                    }
                }
            }
        }
        if all_identical {
            return Ok(None);
        }
        source.validate_nodes(
            patch
                .nodes
                .iter()
                .map(|(id, node)| (id, node.as_ref().unwrap())),
        )?;
        let corners_ok = |node: &crate::scene::Node| {
            [
                Point::new(0., 0.),
                Point::new(node.width, 0.),
                Point::new(node.width, node.height),
                Point::new(0., node.height),
            ]
            .into_iter()
            .map(|point| node.transform.point(point))
            .all(|point| {
                point.finite() && point.x.abs() <= 16_000_000. && point.y.abs() <= 16_000_000.
            })
        };
        if patch
            .nodes
            .iter()
            .any(|(id, next)| !corners_ok(&source.nodes[id]) || !corners_ok(next.as_ref().unwrap()))
        {
            return Ok(None);
        }
        let mut pure_translation = true;
        let mut any_affine = false;
        let mut own_only_ids = Vec::new();
        let mut subtree_ids = Vec::new();
        for (id, next_opt) in &patch.nodes {
            let old_node = &source.nodes[id];
            let next_node = next_opt.as_ref().unwrap();
            let same_size = old_node.width.to_bits() == next_node.width.to_bits()
                && old_node.height.to_bits() == next_node.height.to_bits();
            let same_transform = old_node
                .transform
                .0
                .iter()
                .zip(next_node.transform.0)
                .all(|(a, b)| a.to_bits() == b.to_bits());
            let same_linear = old_node.transform.0[..4]
                .iter()
                .zip(&next_node.transform.0[..4])
                .all(|(a, b)| a.to_bits() == b.to_bits());
            pure_translation &= same_size && same_linear;
            any_affine |= !same_linear;
            if same_transform {
                own_only_ids.push(id.clone());
            } else {
                subtree_ids.push(id.clone());
            }
            let old_sz = crate::editing::serialized_size(&old_node.transform)
                .and_then(|t| {
                    Ok(t + if same_size {
                        0
                    } else {
                        crate::editing::serialized_size(&old_node.width)?
                            + crate::editing::serialized_size(&old_node.height)?
                    })
                })
                .map_err(|e| e.to_string())?;
            let new_sz = crate::editing::serialized_size(&next_node.transform)
                .and_then(|t| {
                    Ok(t + if same_size {
                        0
                    } else {
                        crate::editing::serialized_size(&next_node.width)?
                            + crate::editing::serialized_size(&next_node.height)?
                    })
                })
                .map_err(|e| e.to_string())?;
            bytes = bytes - old_sz + new_sz;
        }
        crate::capacity::check_document_bytes(bytes)?;
        let rect = |node: &crate::scene::Node| {
            let bounds = Rect::from_points(
                [
                    Point::new(0., 0.),
                    Point::new(node.width, 0.),
                    Point::new(node.width, node.height),
                    Point::new(0., node.height),
                ]
                .into_iter()
                .map(|point| node.transform.point(point)),
            )
            .expand(2);
            [
                bounds.x as f64,
                bounds.y as f64,
                bounds.w as f64,
                bounds.h as f64,
            ]
        };
        let rects: Vec<_> = patch
            .nodes
            .iter()
            .flat_map(|(id, next)| [rect(&source.nodes[id]), rect(next.as_ref().unwrap())])
            .collect();
        let device_shift = if pure_translation {
            let transforms: std::collections::BTreeMap<_, _> = patch
                .nodes
                .iter()
                .map(|(id, next)| (id.clone(), next.as_ref().unwrap().transform))
                .collect();
            integer_page_root_device_shift(
                source,
                &transforms,
                &index.page_roots,
                self.camera_prepare.as_ref().map(|cache| cache.key.2.2),
            )
        } else {
            None
        };
        self.pose_prefix = None;
        self.clear_settled_cuts();
        self.retained_source_size = None;
        self.source_doc.as_mut().unwrap().nodes.share();
        for (id, next_opt) in &patch.nodes {
            let next_node = next_opt.as_ref().unwrap();
            let old_node = &self.source_doc.as_ref().unwrap().nodes[id];
            let size_changed = old_node.width.to_bits() != next_node.width.to_bits()
                || old_node.height.to_bits() != next_node.height.to_bits();
            if size_changed {
                self.paths.remove(id);
            }
            for doc_opt in [
                self.source_doc.as_mut(),
                self.doc.as_mut(),
                self.text_base.as_mut(),
            ] {
                if let Some(target) = doc_opt.and_then(|d| d.nodes.get_mut(id)) {
                    target.transform = next_node.transform;
                    target.width = next_node.width;
                    target.height = next_node.height;
                }
            }
        }
        self.source_doc_bytes = Some(bytes);
        let previous_revision = self.geo_revision;
        self.geo_revision += 1;
        if pose.is_some() {
            self.layout_dirty = false;
            self.layout_resolved_pages = None;
            self.layout_noop_verified = false;
            self.interaction_transform_revision = Some((
                previous_revision,
                self.geo_revision,
                patch.nodes.keys().cloned().collect(),
            ));
        } else {
            self.layout_dirty = true;
            self.layout_resolved_pages = None;
            self.layout_noop_verified = true;
            self.interaction_transform_revision = None;
        }
        let index = self.render_index.as_ref().unwrap();
        if self.source_compile_context.is_none()
            && let Some(cache) = &mut self.world_support
            && cache.revision == previous_revision
            && let Some(support) = Arc::get_mut(&mut cache.index)
        {
            if !own_only_ids.is_empty() {
                support.invalidate_leaf_transforms(own_only_ids.iter(), &index.parents);
            }
            if !subtree_ids.is_empty() {
                support.invalidate_subtrees(
                    self.doc.as_deref().unwrap(),
                    subtree_ids.iter().map(String::as_str),
                );
            }
            cache.revision = self.geo_revision;
        }
        if let Some(pcache) = &mut self.page_support {
            pcache.invalidate_nodes(
                previous_revision,
                self.geo_revision,
                patch.nodes.keys(),
                &index.parents,
                false,
            );
        }
        let pose_ids: Vec<String> = patch.nodes.keys().cloned().collect();
        let cpu_own = own_only_ids.clone();
        let cpu_sub = subtree_ids.clone();
        if let Some(cache) = &mut self.camera_prepare {
            if pure_translation {
                cache.translated(
                    self.doc.as_ref().unwrap(),
                    patch.nodes.keys().cloned(),
                    self.geo_revision,
                    &index.parents,
                    device_shift,
                );
            } else {
                cache.geometry_patched(
                    self.doc.as_ref().unwrap(),
                    own_only_ids.into_iter(),
                    subtree_ids.into_iter(),
                    self.geo_revision,
                    &index.parents,
                    any_affine,
                );
            }
        }
        if pure_translation {
            self.note_pose_ids(&pose_ids);
        } else {
            self.note_pose_patch(&cpu_own, &cpu_sub);
        }
        Ok(Some(crate::dirty_region::clipped_root_patch_damage(
            self.doc.as_ref().unwrap(),
            rects,
            patch.nodes.keys().cloned().collect(),
            &self.fonts,
            pure_translation.then_some(true),
        )))
    }
    fn install_document(&mut self, doc: impl Into<Document>) -> Result<(), String> {
        self.install_document_policy(DocumentInstall::Load {
            document: doc.into(),
            measure_size: true,
        })
    }
    fn install_document_policy(&mut self, input: DocumentInstall) -> Result<(), String> {
        let (mut doc, retain_index, measure_size, checked_bytes, local_nodes, stable_images) =
            match input {
                DocumentInstall::Load {
                    mut document,
                    measure_size,
                } => {
                    document.validate()?;
                    document.normalize_spatial_schema();
                    (document, false, measure_size, None, None, false)
                }
                DocumentInstall::Patch {
                    applied,
                    retain_index,
                } => {
                    let (mut document, bytes, local_nodes, stable_images) =
                        applied.into_install_parts();
                    document.normalize_spatial_schema();
                    (
                        document,
                        retain_index,
                        false,
                        Some(bytes),
                        local_nodes,
                        stable_images,
                    )
                }
            };
        // Preserve exact authored strings while sharing identical immutable
        // payload allocations. Derived snapshots and packet preparation can
        // then recognize a retained image without copying/hash-scanning it at
        // every camera. This changes no serialized value or resource grant.
        let mut image_owners =
            std::collections::HashMap::<std::sync::Arc<str>, std::sync::Arc<str>>::new();
        if local_nodes.is_none() {
            for n in doc.nodes.values_mut() {
                n.compact_storage();
                for paint in n
                    .fills
                    .iter_mut()
                    .chain(n.strokes.iter_mut().map(|s| &mut s.paint))
                {
                    if let Some(uri) = &mut paint.image {
                        *uri = image_owners
                            .entry(uri.clone())
                            .or_insert_with(|| uri.clone())
                            .clone();
                    }
                }
            }
        }
        let fonts = if local_nodes.is_some() {
            self.fonts.clone()
        } else {
            self.fonts.with_resources(&doc.fonts)?
        };
        // Parsing, validation and font admission can all fail. Keep the
        // current scene intact until they succeed, then reclaim its memory
        // before allocating the new render index and derived caches.
        if local_nodes.is_none() && self.doc.as_ref().is_some_and(|old| old.id != doc.id) {
            self.release_document_scene_state();
        }
        let previous_partial = self.layout_resolved_pages.is_some();
        let previous = self
            .doc
            .as_ref()
            .filter(|old| {
                !self.layout_dirty
                    && !previous_partial
                    && self.animation_sample.is_none()
                    && old.id == doc.id
                    && old.pages == doc.pages
                    && old.fonts == doc.fonts
                    && old.color_management == doc.color_management
                    && old.raster_profile == doc.raster_profile
                    && old.animations.is_empty()
                    && doc.animations.is_empty()
            })
            .cloned();
        let pre_rich_base = self.text_base.as_ref().or(self.doc.as_ref());
        let resolved_source = previous.is_some()
            && self
                .source_doc
                .as_ref()
                .zip(pre_rich_base)
                .is_some_and(|(source, resolved)| {
                    source == resolved
                        && !self.has_sketch_masks()
                        && !crate::repeat::has_repeats(source)
                        && !crate::vector_brush::has_layered_brushes(source)
                        && !crate::spatial::has_spatial(source)
                });
        self.pending_layout = resolved_source.then(|| pre_rich_base.cloned()).flatten();
        let stashed_camera = self.camera_prepare.take();
        let stashed_cpu = std::mem::take(&mut self.cpu_geometry);
        // A material edit or shared interaction can invalidate these page
        // facts lazily. Never retag an older snapshot as the current one
        // during a second install before the next compilation.
        let stashed_world = self
            .world_support
            .take()
            .filter(|cache| cache.revision == self.geo_revision);
        let stashed_page = self.page_support.take();
        self.pending_camera = if stashed_camera.is_some()
            || stashed_world.is_some()
            || stashed_page.is_some()
            || stashed_cpu.has_entries()
        {
            previous.map(|doc| {
                (
                    doc,
                    stashed_camera,
                    stashed_world,
                    stashed_page,
                    resolved_source,
                )
            })
        } else {
            None
        };
        self.pending_cpu_geometry = if self.pending_camera.is_some() {
            Some(stashed_cpu)
        } else {
            None
        };
        self.images.set_color_settings(doc.color_management);
        self.images.set_encoded_srgb(doc.declared_encoded_srgb());
        if !stable_images {
            self.images.retain_document(&doc);
            self.image_planes = crate::image_plane::ImagePlaneCache::default();
        }
        if let Some(old_doc) = self.doc.as_ref()
            && old_doc.fonts != doc.fonts
        {
            // When doc.fonts only adds new resources without removing or mutating
            // any existing font entry, non-text vector/shape paths stay valid;
            // only text nodes and pending CPU/camera caches need invalidation.
            let pure_addition = old_doc
                .fonts
                .iter()
                .all(|(id, font)| doc.fonts.get(id) == Some(font));
            if pure_addition {
                self.paths
                    .retain(|id, _| doc.nodes.get(id).is_some_and(|n| n.kind != "text"));
            } else {
                self.paths.clear();
            }
            self.line_basis.clear();
            self.pending_camera = None;
            self.pending_cpu_geometry = None;
            self.camera_prepare = None;
            self.cpu_geometry.clear();
        }
        let same_path = |id: &String| {
            self.doc
                .as_ref()
                .and_then(|old| old.nodes.get(id))
                .zip(doc.nodes.get(id))
                .is_some_and(|(old, new)| old.same_geometry(new))
        };
        if let Some(ids) = &local_nodes {
            for id in ids {
                if !same_path(id) {
                    self.paths.remove(id);
                }
            }
        } else {
            self.paths.retain(|id, _| same_path(id));
        }
        self.text_base = None;
        // Loading historically admits by input size; oversized normalized
        // documents keep that behaviour, but cannot take the local fast path.
        self.source_doc_bytes = if measure_size {
            crate::editing::serialized_document_size(&doc).ok()
        } else {
            checked_bytes
        };
        if self.source_doc_bytes.is_some() {
            doc.nodes.share();
        }
        self.retained_source_size = None;
        if !retain_index || self.render_index.is_none() {
            self.render_index = Some(Arc::new(crate::render_index::RenderIndex::new(&doc)));
        }
        let doc = SharedDocument::from(doc);
        self.source_doc = Some(doc.clone());
        self.doc = Some(doc);
        self.fonts = fonts;
        if self
            .doc
            .as_ref()
            .is_some_and(|document| self.fonts.adopt_sketch_source_fonts(document))
        {
            self.paths.clear();
            self.line_basis.clear();
            self.pending_camera = None;
            self.pending_cpu_geometry = None;
            self.camera_prepare = None;
            self.cpu_geometry.clear();
        }
        self.animation_base = None;
        self.animation_sample = None;
        self.layout_dirty = true;
        self.layout_resolved_pages = None;
        self.layout_noop_verified = false;
        self.geo_revision += 1;
        self.camera_prepare = None;
        self.camera_residency.clear();
        self.world_support = None;
        self.page_support = None;
        self.source_compile_context = None;
        self.pose_prefix = None;
        self.clear_settled_cuts();
        Ok(())
    }
    fn clear_settled_cuts(&self) {
        let mut cuts = self
            .settled_cuts
            .lock()
            .unwrap_or_else(|err| err.into_inner());
        cuts.entries.clear();
        cuts.bytes = 0;
    }
    /// Keep only checkpoints that cannot contain the moved node.
    fn retain_settled_cuts(&self, parent: &str, edited: usize) {
        let mut cuts = self
            .settled_cuts
            .lock()
            .unwrap_or_else(|err| err.into_inner());
        cuts.entries
            .retain(|cut| cut.parent == parent && cut.index <= edited);
        cuts.bytes = cuts
            .entries
            .iter()
            .map(|cut| cut.pixels.len() * std::mem::size_of::<Pixel>())
            .sum();
    }
    pub fn stats(&self) -> &Stats {
        &self.stats
    }
    pub fn linear_tile_cache_len(&self) -> usize {
        self.linear_tiles.len()
    }
    pub fn compositing_ledger(&self) -> CompositingLedger {
        let tile_bytes = self
            .tiled
            .as_ref()
            .map_or(0, crate::tiled_renderer::TiledRenderer::resident_bytes);
        let total_bytes = self.scene_peak_bytes.saturating_add(tile_bytes);
        CompositingLedger {
            scene_peak_bytes: self.scene_peak_bytes,
            tile_resident_bytes: tile_bytes,
            rendered_tile_vram_mb: (tile_bytes >> 20) as u32,
            total_vram_mb: (total_bytes >> 20) as u32,
            tile_vram_ratio: if total_bytes > 0 {
                (tile_bytes as f32) / (total_bytes as f32)
            } else {
                0.
            },
            budget_rejections: self.budget_rejections,
            last_rejection: self.last_rejection.map(|r| RejectionInfo {
                requested_bytes: r.0,
                live_bytes: r.1,
            }),
        }
    }
    /// The shared GPU memory ledger handle. A host that owns the allocating
    /// device installs this same instance there (`NativeGpu::
    /// set_memory_ledger`) before the first compose; clones share one state,
    /// so the export below always reports allocation-side facts.
    pub fn gpu_memory_ledger(&self) -> crate::memory::GpuMemoryLedger {
        self.gpu_memory.clone()
    }
    /// Four-bucket GPU memory breakdown plus peaks, `needs_free` pressure
    /// flag and the five Figma telemetry axes
    /// (`getRendererMemoryBreakdown`/`getRendererGpuMemory` shape).
    pub fn gpu_memory_breakdown(&self) -> GpuMemoryBreakdown {
        let usage = self.gpu_memory.usage();
        GpuMemoryBreakdown {
            texture_bytes: usage.texture_bytes,
            buffer_bytes: usage.buffer_bytes,
            fixed_array_bytes: usage.fixed_array_bytes,
            blob_bytes: usage.blob_bytes,
            peak_texture_bytes: usage.peak_texture_bytes,
            peak_buffer_bytes: usage.peak_buffer_bytes,
            peak_fixed_array_bytes: usage.peak_fixed_array_bytes,
            peak_blob_bytes: usage.peak_blob_bytes,
            peak_total_bytes: usage.peak_total_bytes,
            total_bytes: usage.total_bytes(),
            limit_bytes: self.gpu_memory.limit_bytes(),
            needs_free: self.gpu_memory.needs_free(),
            free_events: usage.free_events,
            rejections: usage.rejections,
            figma_axes: crate::render_telemetry::FigmaGpuMemoryAxes::from(&usage),
        }
    }
    pub fn parse_options(&self, mut value: serde_json::Value) -> Result<RenderOptions, String> {
        let fields = value
            .as_object_mut()
            .ok_or("Render options must be an object")?;
        if !fields.contains_key("rasterProfile") {
            let profile = self
                .source_doc
                .as_ref()
                .and_then(|d| d.raster_profile)
                .unwrap_or(if self.color_settings().is_some() {
                    crate::fidelity::RasterProfile::Figma
                } else {
                    crate::fidelity::RasterProfile::Analytic
                });
            fields.insert(
                "rasterProfile".into(),
                serde_json::to_value(profile).map_err(|e| e.to_string())?,
            );
        }
        serde_json::from_value(value).map_err(|e| e.to_string())
    }
    pub(crate) fn prepare_frame(&mut self, options: &RenderOptions) -> Result<(), String> {
        if let Some(request) = &options.animation {
            let base = self
                .animation_base
                .as_ref()
                .or(self.doc.as_ref())
                .ok_or("Load document first")?;
            let clip = base
                .animations
                .iter()
                .find(|c| c.id == request.clip_id)
                .ok_or("Animation clip not found")?;
            if clip.page_id != options.page_id {
                return Err("Animation clip belongs to another page".into());
            }
        }
        self.prepare_animation(options.animation.as_ref())
    }
    pub(crate) fn prepare_animation(
        &mut self,
        request: Option<&crate::animation::Sample>,
    ) -> Result<(), String> {
        if self.animation_sample.as_ref() == request {
            return Ok(());
        }
        if let Some(request) = request {
            let candidate = if self.animation_base.is_none() {
                self.resolve_layout()?;
                if self.has_sketch_masks()
                    || self.source_doc.as_ref().is_some_and(|d| {
                        crate::repeat::has_repeats(d) || crate::spatial::has_spatial(d)
                    })
                {
                    // Sample editable sources first, then regenerate every appearance.
                    let mut base = self.source_doc.as_ref().unwrap().clone();
                    crate::design_system::resolve_authored(&mut base)?;
                    crate::components::resolve(&mut base)?;
                    crate::layout::resolve(&mut base, &self.fonts)?;
                    crate::curve_boolean::resolve(&mut base)?;
                    Some(base)
                } else {
                    Some(
                        self.text_base
                            .as_ref()
                            .or(self.doc.as_ref())
                            .ok_or("Load document first")?
                            .clone(),
                    )
                }
            } else {
                None
            };
            let (mut sampled, _) = crate::animation::sample_validated(
                self.animation_base.as_ref().or(candidate.as_ref()).unwrap(),
                request,
                Some(&self.fonts),
            )?;
            if self.animation_base.is_none() {
                self.animation_base = candidate;
            }
            self.paths.retain(|id, _| {
                self.doc
                    .as_ref()
                    .and_then(|d| d.nodes.get(id))
                    .zip(sampled.nodes.get(id))
                    .is_some_and(|(a, b)| a.same_geometry(b))
            });
            crate::curve_boolean::resolve(&mut sampled)?;
            crate::repeat::resolve(&mut sampled)?;
            crate::vector_brush::resolve_layers(&mut sampled)?;
            crate::connectors::resolve_labels(&mut sampled, Some(&self.fonts))?;
            if self.has_sketch_masks() {
                crate::sketch_masks::resolve(&mut sampled, &self.fonts)?;
            }
            crate::font::expand_rich_text(&mut sampled, &self.fonts)?;
            crate::spatial::resolve_with_fonts(&mut sampled, &self.fonts)?;
            self.doc = Some(sampled.into());
            // Spacing keyframes already reflowed untracked children inside
            // sample_validated and restored tracked poses. Do not solve layout
            // again: that would overwrite interpolated position tracks.
            self.layout_dirty = false;
            self.layout_resolved_pages = None;
            self.layout_noop_verified = false;
            self.animation_sample = Some(request.clone());
        } else if let Some(mut base) = self.animation_base.take() {
            self.paths.retain(|id, _| {
                self.doc
                    .as_ref()
                    .and_then(|d| d.nodes.get(id))
                    .zip(base.nodes.get(id))
                    .is_some_and(|(a, b)| a.same_geometry(b))
            });
            crate::repeat::resolve(&mut base)?;
            crate::vector_brush::resolve_layers(&mut base)?;
            crate::connectors::resolve_labels(&mut base, Some(&self.fonts))?;
            if self.has_sketch_masks() {
                crate::sketch_masks::resolve(&mut base, &self.fonts)?;
            }
            crate::font::expand_rich_text(&mut base, &self.fonts)?;
            crate::spatial::resolve_with_fonts(&mut base, &self.fonts)?;
            self.doc = Some(base);
            self.animation_sample = None;
            self.layout_dirty = false;
            self.layout_resolved_pages = None;
            self.layout_noop_verified = false;
        }
        // Sampling and restoring the authored page replace the resolved
        // scene without changing its geometry revision.
        self.invalidate_page_projection();
        Ok(())
    }
    fn note_pose_ids(&mut self, ids: &[String]) {
        let next = self.geo_revision;
        if !self.doc.is_some() || !self.render_index.is_some() {
            self.cpu_geometry.clear();
            return;
        }
        let dirty = {
            let doc = self.doc.as_ref().unwrap();
            let parents = &self.render_index.as_ref().unwrap().parents;
            crate::pose_geometry::dirty_pose(doc, ids, parents)
        };
        self.cpu_geometry.apply_removal(dirty, next);
    }
    fn note_pose_patch(&mut self, own_only: &[String], subtree: &[String]) {
        let next = self.geo_revision;
        if !self.doc.is_some() || !self.render_index.is_some() {
            self.cpu_geometry.clear();
            return;
        }
        let dirty = {
            let doc = self.doc.as_ref().unwrap();
            let parents = &self.render_index.as_ref().unwrap().parents;
            crate::pose_geometry::dirty_patch(doc, own_only, subtree, parents)
        };
        self.cpu_geometry.apply_removal(dirty, next);
    }
    fn restore_resolved_camera(&mut self) {
        let pending_cpu = self.pending_cpu_geometry.take();
        let Some((before, camera_cache, world_cache, page_cache, _)) = self.pending_camera.take()
        else {
            return;
        };
        let Some(after) = self.doc.as_ref() else {
            return;
        };
        // Reparenting, generated-node insertion/removal and order changes need
        // the old full rebuild. Never infer unchanged topology from a patch hint.
        if before.nodes.len() != after.nodes.len()
            || before.nodes.iter().any(|(id, n)| {
                after
                    .nodes
                    .get(id)
                    .is_none_or(|next| n.children != next.children)
            })
        {
            return;
        }
        let mut own_only = Vec::new();
        let mut subtree = Vec::new();
        let mut clear_metadata = false;
        let mut properties_dirty = false;
        for (id, next) in &after.nodes {
            let old = &before.nodes[id];
            if old == next {
                continue;
            }
            let same_transform = old
                .transform
                .0
                .iter()
                .zip(next.transform.0)
                .all(|(a, b)| a.to_bits() == b.to_bits());
            let same_linear = old.transform.0[..4]
                .iter()
                .zip(&next.transform.0[..4])
                .all(|(a, b)| a.to_bits() == b.to_bits());
            if old.visible != next.visible
                || (old.opacity > 0.) != (next.opacity > 0.)
                || old.render_children() != next.render_children()
                || old.effects != next.effects
                || old.blend != next.blend
                || old.mask != next.mask
                || old.clip != next.clip
            {
                clear_metadata = true;
                properties_dirty = true;
            } else if !same_linear {
                clear_metadata = true;
            }
            if same_transform
                && !old.derived_text_paint
                && !next.derived_text_paint
                && old.visible == next.visible
                && old.mask == next.mask
            {
                own_only.push(id.clone());
            } else {
                subtree.push(id.clone());
            }
        }
        let parents = crate::render_index::Parents::new(after);
        let quantized = self.fonts.glyph_origin_quantization();
        if !properties_dirty
            && self.source_compile_context.is_none()
            && let Some(mut support_cache) = world_cache
            && support_cache.quantized == quantized
            && let Some(support) = Arc::get_mut(&mut support_cache.index)
        {
            if !own_only.is_empty() {
                support.invalidate_leaf_transforms(own_only.iter(), &parents);
            }
            if !subtree.is_empty() {
                support.invalidate_transforms(after, subtree.iter(), &parents);
            }
            support_cache.revision = self.geo_revision;
            self.world_support = Some(support_cache);
        }
        if let Some(mut pcache) = page_cache {
            let prev_rev = pcache.revision;
            pcache.invalidate_nodes(
                prev_rev,
                self.geo_revision,
                own_only.iter().chain(subtree.iter()),
                &parents,
                properties_dirty,
            );
            self.page_support = Some(pcache);
        }
        let dirty = crate::pose_geometry::dirty_patch(after, &own_only, &subtree, &parents);
        if let Some(mut cache) = camera_cache {
            cache.geometry_patched(
                after,
                own_only.into_iter(),
                subtree.into_iter(),
                self.geo_revision,
                &parents,
                clear_metadata,
            );
            self.camera_prepare = Some(cache);
        }
        if let Some(mut cache) = pending_cpu {
            cache.apply_removal(dirty, self.geo_revision);
            self.cpu_geometry = cache;
        }
    }
    pub(crate) fn has_sketch_masks(&self) -> bool {
        self.render_index
            .as_ref()
            .is_some_and(|index| !index.sketch_mask_owners.is_empty())
    }
    /// Complete preparation for every page. Operations outside a page-scoped
    /// render (edits, exports, geometry queries) keep this full contract.
    pub(crate) fn resolve_layout(&mut self) -> Result<(), String> {
        if self.layout_resolved_pages.is_some() {
            self.discard_partial_layout();
        }
        self.resolve_layout_full()
    }
    /// Prepare only the requested page and the nodes it transitively reads.
    /// First paint on a multi-page document must not resolve unrelated pages.
    pub(crate) fn resolve_layout_for_page(&mut self, page_id: &str) -> Result<(), String> {
        let Some(doc) = self.doc.as_ref() else {
            return Ok(());
        };
        if !doc.pages.iter().any(|page| page.id == page_id) {
            return Ok(());
        }
        if !self.layout_dirty {
            if self.layout_resolved_pages.is_none() {
                return Ok(());
            }
            if self
                .layout_resolved_pages
                .as_ref()
                .is_some_and(|pages| pages.contains(page_id))
            {
                return Ok(());
            }
            return self.resolve_layout_page(page_id, true);
        }
        // Edited snapshots keep their existing pending-plan resolution path.
        if self.pending_layout.is_some()
            || self.pending_camera.is_some()
            || self.pending_cpu_geometry.is_some()
            || self.layout_noop_verified
            || self.doc.as_ref().is_none_or(|doc| doc.pages.len() <= 1)
        {
            return self.resolve_layout_full();
        }
        self.resolve_layout_page(page_id, false)
    }
    fn discard_partial_layout(&mut self) {
        self.layout_resolved_pages = None;
        if let Some(source) = self.source_doc.clone() {
            self.doc = Some(source);
        }
        self.text_base = None;
        self.pending_layout = None;
        self.pending_camera = None;
        self.pending_cpu_geometry = None;
        self.layout_dirty = true;
        self.layout_noop_verified = false;
        self.paths.clear();
        self.local_strokes = Default::default();
        self.camera_prepare = None;
        self.cpu_geometry.clear();
        self.line_basis.clear();
        self.world_support = None;
        self.page_support = None;
        self.camera_residency.clear();
        self.pose_prefix = None;
        self.display_budget_cache = None;
        self.scene_features = None;
        self.plain_root_cache = None;
        self.analytic_backdrop_page = None;
        self.exact_viewports.clear();
        self.pan_tiles.clear();
        self.settled_off_bucket_exact = None;
        self.clear_settled_cuts();
    }
    fn resolve_layout_page(&mut self, page_id: &str, incremental: bool) -> Result<(), String> {
        let Some(scope) = self
            .doc
            .as_ref()
            .and_then(|doc| crate::page_scope::collect(doc, page_id))
        else {
            return Ok(());
        };
        if scope.needs_full {
            if incremental {
                self.discard_partial_layout();
            }
            return self.resolve_layout_full();
        }
        let before = self.doc.as_ref().unwrap().clone();
        let previous_text_base = self.text_base.clone();
        let prepared = self.prepare_page_scope(&scope);
        match prepared {
            Ok(true) => {}
            Ok(false) => {
                self.doc = Some(before);
                self.text_base = previous_text_base;
                if incremental {
                    self.discard_partial_layout();
                }
                return self.resolve_layout_full();
            }
            Err(error) => {
                self.doc = Some(before);
                self.text_base = previous_text_base;
                return Err(error);
            }
        }
        if incremental {
            if let Some(pages) = &mut self.layout_resolved_pages {
                pages.insert(page_id.to_owned());
            } else {
                self.layout_resolved_pages =
                    Some(std::collections::BTreeSet::from([page_id.to_owned()]));
            }
        } else {
            self.layout_dirty = false;
            self.layout_resolved_pages =
                Some(std::collections::BTreeSet::from([page_id.to_owned()]));
            self.pending_layout = None;
        }
        self.layout_noop_verified = false;
        self.scene_features = None;
        self.plain_root_cache = None;
        self.analytic_backdrop_page = None;
        self.display_budget_cache = None;
        Ok(())
    }
    fn prepare_page_scope(
        &mut self,
        scope: &crate::page_scope::PageScope,
    ) -> Result<bool, String> {
        let exact_source_bytes = self.source_doc_bytes.filter(|_| {
            self.layout_dirty
                && self.layout_resolved_pages.is_none()
                && self.source_doc.as_ref().zip(self.doc.as_ref()).is_some_and(
                    |(source, doc)| Arc::ptr_eq(&source.0, &doc.0),
                )
        });
        let Self {
            doc,
            fonts,
            text_base,
            ..
        } = self;
        let Some(doc) = doc.as_mut() else {
            return Ok(false);
        };
        let selected_bytes = |doc: &Document,
                              ids: &std::collections::BTreeSet<String>|
         -> Option<usize> {
            let mut total = 0usize;
            for id in ids {
                let node = doc.nodes.get(id)?;
                let size = crate::editing::serialized_size(node).ok()?;
                total = total.checked_add(size)?;
            }
            Some(total)
        };
        let before_selected = exact_source_bytes.and_then(|_| selected_bytes(doc, &scope.nodes));
        crate::design_system::resolve_authored_selected(doc, &scope.nodes, &scope.roots)?;
        if scope.nodes.iter().any(|id| {
            doc.nodes.get(id).is_some_and(|node| {
                node.component.is_some()
                    || node.component_set
                    || node.instance.is_some()
                    || node.instance_origin.is_some()
            })
        }) {
            let known_bytes = match (exact_source_bytes, before_selected) {
                (Some(base), Some(before)) => {
                    selected_bytes(doc, &scope.nodes).and_then(|after| {
                        let total = i128::from(base as u64)
                            + i128::from(after as u64)
                            - i128::from(before as u64);
                        usize::try_from(total).ok()
                    })
                }
                _ => None,
            };
            crate::components::resolve_roots_scoped(
                doc,
                &scope.nodes,
                &scope.roots,
                known_bytes,
            )?;
        }
        let active = crate::page_scope::reachable_nodes(doc, &scope.roots);
        if active.iter().any(|id| {
            doc.nodes
                .get(id)
                .is_some_and(|node| node.repeat.is_some() || node.spatial.is_some())
        }) {
            return Ok(false);
        }
        crate::code_blocks::resolve_selected(doc, &active)?;
        crate::layout::resolve_roots(doc, fonts, Some(&scope.roots))?;
        if active
            .iter()
            .any(|id| doc.nodes.get(id).is_some_and(|node| node.connector.is_some()))
        {
            crate::connectors::resolve(doc)?;
        }
        crate::curve_boolean::resolve_roots(doc, Some(&scope.roots))?;
        doc.validate_nodes(
            active
                .iter()
                .filter_map(|id| doc.nodes.get(id).map(|node| (id, node))),
        )?;
        crate::vector_brush::resolve_layers_selected(doc, &active)?;
        let active = crate::page_scope::reachable_nodes(doc, &scope.roots);
        crate::connectors::resolve_labels_selected(doc, Some(&*fonts), &active)?;
        if active
            .iter()
            .any(|id| doc.nodes.get(id).is_some_and(|node| node.mask || node.sketch_fade.is_some()))
        {
            crate::sketch_masks::resolve_selected(
                doc,
                fonts,
                &active,
                &scope.roots,
                &scope.page_id,
            )?;
        }
        let active = crate::page_scope::reachable_nodes(doc, &scope.roots);
        let pre_rich = (fonts.has_any_colr_face()
            || active.iter().any(|id| {
                doc.nodes.get(id).is_some_and(|node| {
                    node.kind == "text"
                        && node
                            .text_runs
                            .iter()
                            .any(|run| run.color.is_some() || run.underline || run.strikethrough)
                })
            }))
        .then(|| doc.clone());
        crate::font::expand_rich_text_selected(doc, fonts, &active)?;
        *text_base = if active.iter().any(|id| {
            doc.nodes
                .get(id)
                .is_some_and(|node| node.derived_text_paint)
        }) {
            pre_rich
        } else {
            None
        };
        Ok(!active
            .iter()
            .any(|id| doc.nodes.get(id).is_some_and(|node| node.spatial.is_some())))
    }
    fn resolve_layout_full(&mut self) -> Result<(), String> {
        if !self.layout_dirty {
            return Ok(());
        }
        if self.layout_noop_verified {
            self.layout_noop_verified = false;
            self.layout_dirty = false;
            self.layout_resolved_pages = None;
            return Ok(());
        }
        let scope = match (&self.pending_layout, &self.doc) {
            (Some(before), Some(after)) => crate::component_updates::plan(before, after)?,
            _ => None,
        };
        let sketch_masks = self.has_sketch_masks();
        let any_colr = self.fonts.has_any_colr_face();
        if let Some(doc) = &mut self.doc {
            let colr_candidates = any_colr
                && doc
                    .nodes
                    .values()
                    .any(|n| n.kind == "text" && !n.text.is_ascii());
            if !colr_candidates
                && !doc.nodes.values().any(|n| {
                    n.auto_corners
                        || n.layout.is_some()
                        || n.sizing.is_some()
                        || n.constraints.is_some()
                })
                && !crate::repeat::has_repeats(doc)
                && !crate::vector_brush::has_layered_brushes(doc)
                && !crate::connectors::has_connector_labels(doc)
                && !crate::components::has_components(doc)
                && !crate::spatial::has_spatial(doc)
                && doc.design_system.is_none()
                && !doc
                    .nodes
                    .values()
                    .any(|n| n.boolean_operation.is_some() || !n.text_runs.is_empty())
            {
                if sketch_masks {
                    let before = doc.clone();
                    if let Err(error) = crate::sketch_masks::resolve(doc, &self.fonts) {
                        *doc = before;
                        return Err(error);
                    }
                }
                self.layout_dirty = false;
                self.layout_resolved_pages = None;
                self.pending_layout = None;
                self.restore_resolved_camera();
                return Ok(());
            }
            let before = doc.clone();
            let resolved = if let Some(scope) = &scope {
                crate::component_updates::resolve_plan(doc, &self.fonts, scope)
            } else {
                crate::design_system::resolve_authored(doc)
                    .and_then(|()| crate::components::resolve(doc))
                    .and_then(|()| crate::layout::resolve(doc, &self.fonts))
                    .and_then(|()| crate::curve_boolean::resolve(doc))
                    .and_then(|()| crate::components::check_budget(doc))
                    .and_then(|()| doc.validate())
            };
            if let Err(error) = resolved
                .and_then(|()| crate::repeat::resolve(doc))
                .and_then(|()| crate::vector_brush::resolve_layers(doc))
                .and_then(|()| crate::connectors::resolve_labels(doc, Some(&self.fonts)))
                .and_then(|()| {
                    let pre_rich = (colr_candidates
                        || doc.nodes.values().any(|n| {
                            n.text_runs
                                .iter()
                                .any(|r| r.color.is_some() || r.underline || r.strikethrough)
                        }))
                    .then(|| doc.clone());
                    if sketch_masks {
                        crate::sketch_masks::resolve(doc, &self.fonts)?;
                    }
                    if scope.is_some()
                        && !sketch_masks
                        && let (Some(old_pre_rich), Some((old_resolved, _, _, _, _))) =
                            (&self.pending_layout, &self.pending_camera)
                    {
                        let reusable_ids: Vec<String> = doc
                            .nodes
                            .values()
                            .filter(|n| {
                                n.kind == "text"
                                    && ((any_colr && !n.text.is_ascii())
                                        || n.text_runs.iter().any(|r| {
                                            r.color.is_some() || r.underline || r.strikethrough
                                        }))
                                    && old_pre_rich.nodes.get(&n.id) == Some(*n)
                                    && old_resolved.nodes.get(&n.id).is_some_and(|exp| {
                                        exp.derived_text_paint
                                            && exp.kind == "group"
                                            && exp
                                                .children
                                                .iter()
                                                .all(|cid| old_resolved.nodes.contains_key(cid))
                                    })
                            })
                            .map(|n| n.id.clone())
                            .collect();
                        for id in reusable_ids {
                            let expanded = old_resolved.nodes[&id].clone();
                            for cid in &expanded.children {
                                crate::capacity::check_document_counts(
                                    doc.nodes
                                        .len()
                                        .saturating_add(usize::from(!doc.nodes.contains_key(cid))),
                                    doc.pages.len(),
                                )?;
                                doc.nodes
                                    .insert(cid.clone(), old_resolved.nodes[cid].clone());
                            }
                            doc.nodes.insert(id, expanded);
                        }
                    }
                    crate::font::expand_rich_text(doc, &self.fonts)?;
                    self.text_base = if doc.nodes.values().any(|n| n.derived_text_paint) {
                        pre_rich
                    } else {
                        None
                    };
                    crate::spatial::resolve_with_fonts(doc, &self.fonts)
                })
            {
                *doc = before;
                return Err(error);
            }
            let path_baseline = self
                .pending_camera
                .as_ref()
                .map_or(&before, |(old_resolved, _, _, _, _)| old_resolved);
            self.paths.retain(|id, _| {
                path_baseline
                    .nodes
                    .get(id)
                    .zip(doc.nodes.get(id))
                    .is_some_and(|(a, b)| a.same_geometry(b))
            });
        }
        self.layout_dirty = false;
        self.layout_resolved_pages = None;
        self.pending_layout = None;
        self.restore_resolved_camera();
        Ok(())
    }
    pub fn render(&mut self, options: &RenderOptions) -> Result<Vec<u8>, String> {
        if self.should_budget_display(options) {
            return self.finish_degraded_display(options);
        }
        match self.render_exact(options) {
            Ok(bytes) => Ok(bytes),
            Err(error) if display_pressure(&error) && !self.display_degrade => {
                self.finish_degraded_display(options).map_err(|_| error)
            }
            Err(error) => Err(error),
        }
    }
    /// Opt in to retained tiles for an interactive native analytic display.
    /// Byte exports and readback use the ordinary render entry points.
    #[cfg(not(target_arch = "wasm32"))]
    pub fn render_display_with_tiles(
        &mut self,
        options: &RenderOptions,
    ) -> Result<Vec<u8>, String> {
        if options.raster_profile == crate::fidelity::RasterProfile::Analytic
            && !self.should_budget_display(options)
            && let Some(bytes) = self.tiled_exact_display(options)?
        {
            return Ok(bytes);
        }
        self.render(options)
    }
    fn finish_degraded_display(&mut self, options: &RenderOptions) -> Result<Vec<u8>, String> {
        self.display_degrade = true;
        let degraded = self.render_degraded_display(options);
        self.display_degrade = false;
        self.clear_degrade_prep();
        degraded
    }
    fn clear_degrade_prep(&mut self) {
        self.degrade_frame = None;
        self.degrade_prepared = None;
    }
    /// Analytic display whose viewport-plus-halo working set cannot hold the
    /// live surfaces. Figma profiles already tile inside `render_once`; color
    /// managed and pixel-preview frames keep that exact entry.
    fn should_budget_display(&mut self, options: &RenderOptions) -> bool {
        if self.display_degrade || options.pixel_preview.is_some() {
            return false;
        }
        if options.raster_profile != crate::fidelity::RasterProfile::Analytic {
            return false;
        }
        if self
            .doc
            .as_ref()
            .is_some_and(|d| d.color_management.is_some())
        {
            return false;
        }
        if options.width == 0
            || options.height == 0
            || options.width > 8192
            || options.height > 8192
            || u64::from(options.width) * u64::from(options.height) > 8_388_608
            || !(0.001..=MAX_CANVAS_SAMPLE_SCALE).contains(&options.view.zoom)
        {
            return false;
        }
        self.exact_display_exceeds_budget(options)
    }
    fn exact_display_exceeds_budget(&mut self, options: &RenderOptions) -> bool {
        let key = (
            self.geo_revision,
            options.page_id.clone(),
            options.view.zoom.to_bits(),
            options.width,
            options.height,
        );
        if !self.layout_dirty
            && let Some((cached_key, cached)) = &self.display_budget_cache
            && *cached_key == key
        {
            return *cached;
        }
        let Some(doc) = self.doc.as_ref() else {
            return false;
        };
        let Some(page) = doc.pages.iter().find(|p| p.id == options.page_id) else {
            return false;
        };
        let mut max_halo = 0.0f64;
        let mut seen = HashSet::<&str>::new();
        fn walk<'a>(
            doc: &'a Document,
            id: &'a str,
            scale: f64,
            max_halo: &mut f64,
            seen: &mut HashSet<&'a str>,
        ) -> bool {
            if !seen.insert(id) {
                return false;
            }
            let Some(n) = doc.nodes.get(id) else {
                return false;
            };
            if !n.visible {
                return false;
            }
            let local = n.transform.max_scale();
            if !local.is_finite() || local > 1e6 || !scale.is_finite() {
                return true;
            }
            let next = scale * local.max(1e-6);
            let halo = n.effect_outset(next);
            if !halo.is_finite() {
                return true;
            }
            *max_halo = max_halo.max(halo);
            n.children
                .iter()
                .any(|child| walk(doc, child, next, max_halo, seen))
        }
        let unbounded = page
            .children
            .iter()
            .any(|id| walk(doc, id, options.view.zoom, &mut max_halo, &mut seen));
        let result = if unbounded || max_halo <= 0. {
            unbounded
        } else {
            let viewport = Rect::new(0, 0, options.width, options.height);
            let halo = max_halo.ceil().min(2048.) as i32;
            let extent = viewport.expand(halo.max(0));
            let pixels = u64::from(extent.w).saturating_mul(u64::from(extent.h));
            // Target, layer, and two filter buffers. This is a lower bound on a
            // single effect stack, not a sum across sibling layers.
            let oversized = pixels
                .saturating_mul(4)
                .saturating_mul(std::mem::size_of::<Pixel>() as u64)
                > COMPOSITING_BYTES as u64
                || pixels > 16_000_000;
            // A single analytic lens reads a certified subset of this rectangle.
            // Let the exact planner try those reads before choosing a preview.
            oversized && (max_halo > 2048. || !regional_glass_page(doc, &page.children))
        };
        if !self.layout_dirty {
            self.display_budget_cache = Some((key, result));
        }
        result
    }
    fn page_background_rgba8(&self, options: &RenderOptions) -> Result<[u8; 4], String> {
        if options.transparent {
            return Ok([0, 0, 0, 0]);
        }
        let doc = self
            .doc
            .as_ref()
            .ok_or("Load a document before rendering")?;
        let page = doc
            .pages
            .iter()
            .find(|p| p.id == options.page_id)
            .ok_or("Page not found")?;
        let pixel = crate::color::pixel(doc.color_management, &page.background, 1.)?;
        Ok(pixel
            .0
            .map(|c| (c.clamp(0., 1.) * 255.).round_ties_even() as u8))
    }
    fn degrade_prepare_guard(&self, options: &RenderOptions) -> Option<Rect> {
        let frame = self.degrade_frame.as_ref()?;
        if frame.page_id != options.page_id
            || frame.x_bits != options.view.x.to_bits()
            || frame.y_bits != options.view.y.to_bits()
            || frame.zoom_bits != options.view.zoom.to_bits()
        {
            return None;
        }
        Some(Rect::new(0, 0, frame.width, frame.height).expand(256))
    }
    /// Split a frame that cannot admit its filter halo or working set. Tiles
    /// share one geometry preparation. A tile that still fails keeps the page
    /// background, so pressure alone does not return an empty error frame.
    /// A non-pressure error is returned only when nothing was painted.
    fn render_degraded_display(&mut self, options: &RenderOptions) -> Result<Vec<u8>, String> {
        self.clear_degrade_prep();
        self.prepare_frame(options)?;
        let background = self.page_background_rgba8(options)?;
        let mut result = vec![0u8; options.width as usize * options.height as usize * 4];
        fill_rgba8(&mut result, background);
        self.degrade_epoch = self.degrade_epoch.wrapping_add(1);
        self.degrade_frame = Some(DegradeFrame {
            epoch: self.degrade_epoch,
            page_id: options.page_id.clone(),
            x_bits: options.view.x.to_bits(),
            y_bits: options.view.y.to_bits(),
            zoom_bits: options.view.zoom.to_bits(),
            width: options.width,
            height: options.height,
        });
        let side = 128u32;
        let mut painted = false;
        let mut pressure_only = true;
        let mut last_error = String::from("Compositing memory budget exceeded");
        for y in (0..options.height).step_by(side as usize) {
            for x in (0..options.width).step_by(side as usize) {
                let w = (options.width - x).min(side);
                let h = (options.height - y).min(side);
                let mut tile = options.clone();
                tile.width = w;
                tile.height = h;
                match self.render_scene_inner_at(
                    &tile,
                    false,
                    Rect::new(x as i32, y as i32, w, h),
                    0,
                ) {
                    Ok(mut planes) => {
                        let bytes = planes.remove(0);
                        painted = true;
                        for row in 0..h as usize {
                            let dst =
                                ((y as usize + row) * options.width as usize + x as usize) * 4;
                            let src = row * w as usize * 4;
                            let n = w as usize * 4;
                            result[dst..dst + n].copy_from_slice(&bytes[src..src + n]);
                        }
                    }
                    Err(error) => {
                        if !display_pressure(&error) {
                            pressure_only = false;
                        }
                        last_error = error;
                    }
                }
            }
        }
        if !painted
            && pressure_only
            && !options.raster_profile.is_export()
            && options.width > 0
            && options.height > 0
        {
            // When device sigma or filter halo exceeds single-tile bounds at extreme zoom,
            // render into a strictly capped (<= 4 MiB) scale-space buffer and reconstruct.
            const MAX_REDUCED_SCRATCH_BYTES: usize = 4 * 1024 * 1024;
            for shift in 1..=6u32 {
                let factor = 1u32 << shift;
                let sw = options.width.div_ceil(factor).max(1);
                let sh = options.height.div_ceil(factor).max(1);
                let Some(bytes_needed) = (sw as usize)
                    .checked_mul(sh as usize)
                    .and_then(|p| p.checked_mul(4))
                else {
                    continue;
                };
                if bytes_needed > MAX_REDUCED_SCRATCH_BYTES {
                    continue;
                }
                let scale = f64::from(factor);
                let next_zoom = options.view.zoom / scale;
                if !(0.001..=MAX_CANVAS_SAMPLE_SCALE).contains(&next_zoom) {
                    break;
                }
                let mut reduced = options.clone();
                reduced.width = sw;
                reduced.height = sh;
                reduced.view.x = options.view.x / scale;
                reduced.view.y = options.view.y / scale;
                reduced.view.zoom = next_zoom;
                if let Ok(small) = self.render_unretained(&reduced)
                    && small.len() == bytes_needed
                {
                    let max_sx = (sw - 1) as f64;
                    let max_sy = (sh - 1) as f64;
                    for dy in 0..options.height {
                        let sy = ((f64::from(dy) + 0.5) / scale - 0.5).clamp(0., max_sy);
                        let y0 = sy.floor() as usize;
                        let y1 = (y0 + 1).min(sh as usize - 1);
                        let wy = sy - y0 as f64;
                        for dx in 0..options.width {
                            let sx = ((f64::from(dx) + 0.5) / scale - 0.5).clamp(0., max_sx);
                            let x0 = sx.floor() as usize;
                            let x1 = (x0 + 1).min(sw as usize - 1);
                            let wx = sx - x0 as f64;
                            let dst = (dy as usize * options.width as usize + dx as usize) * 4;
                            let p00 = (y0 * sw as usize + x0) * 4;
                            let p10 = (y0 * sw as usize + x1) * 4;
                            let p01 = (y1 * sw as usize + x0) * 4;
                            let p11 = (y1 * sw as usize + x1) * 4;
                            for c in 0..4 {
                                let top = f64::from(small[p00 + c]) * (1. - wx)
                                    + f64::from(small[p10 + c]) * wx;
                                let bot = f64::from(small[p01 + c]) * (1. - wx)
                                    + f64::from(small[p11 + c]) * wx;
                                result[dst + c] =
                                    (top * (1. - wy) + bot * wy).round().clamp(0., 255.) as u8;
                            }
                        }
                    }
                    painted = true;
                    break;
                }
            }
        }
        if painted || pressure_only {
            Ok(result)
        } else {
            Err(last_error)
        }
    }
    /// Byte display. An integer analytic camera used to rebuild world tiles
    /// even when a pan missed most of them. On real 117.sketch that cold batch
    /// disagreed with the exact viewport by one channel, so the exact frame is
    /// the certified display. Recent cameras stay cached within one shared
    /// byte budget, so a repeat or a reversal copies them. A later analytic
    /// camera with the same sample phase and an integer device-pixel
    /// translation reuses that frame and rasters only the exposed band plus
    /// effect support. Figma subpixel keeps the tiled batch. Export profiles
    /// and screen-anchored checkerboards keep their own sampling. Analytic
    /// pressure falls through to that batch.
    pub(crate) fn render_exact(&mut self, options: &RenderOptions) -> Result<Vec<u8>, String> {
        if self.analytic_exact_display(options) {
            crate::render_cancellation::checkpoint()?;
            if let Some(bytes) = self.recall_exact_viewport(options) {
                crate::render_cancellation::checkpoint()?;
                // Replaying RGBA bytes does no painter work for this frame.
                self.stats = Stats::default();
                return Ok(bytes);
            }
            if let Ok(Some(bytes)) = self.shift_exact_pan(options) {
                crate::render_cancellation::checkpoint()?;
                self.remember_exact_viewport(options, &bytes)?;
                return Ok(bytes);
            }
            match self.render_unretained(options) {
                Ok(bytes) => {
                    crate::render_cancellation::checkpoint()?;
                    self.remember_exact_viewport(options, &bytes)?;
                    return Ok(bytes);
                }
                Err(error)
                    if error == crate::export::BACKDROP_PADDING_BUDGET_ERROR
                        || display_pressure(&error) =>
                {
                    crate::render_cancellation::checkpoint()?;
                }
                Err(error) => return Err(error),
            }
        }
        if self.integer_bucket_residency(options) {
            match self.assemble_tiled_frame(options, None, TiledAssembly::BudgetFallback) {
                Ok(frame) => return Ok(frame.rgba),
                // The tiled route must admit the support of complete world
                // tiles. The existing viewport renderer can still paint a
                // smaller certified dependency region and keeps its own cap.
                Err(error) if error == crate::export::BACKDROP_PADDING_BUDGET_ERROR => {}
                Err(error) => return Err(error),
            }
        }
        self.render_unretained(options)
    }
    /// Assemble one exact device frame from world-tile residency.
    ///
    /// Admission is the same fail-closed gate the non-analytic profiles use:
    /// an integer camera at an exact bucket zoom, no checkerboard, animation,
    /// pixel preview, interactive effect tier or degraded display, within the
    /// frame-size caps, and no file-backed image rows. Unmanaged pages only:
    /// the linear managed pipeline keeps its certified viewport. A page with a
    /// backdrop reader samples the viewport boundary and keeps the exact
    /// viewport too. An unavailable complete tile frame returns `None` so
    /// the caller can paint the certified viewport. Cancellation propagates.
    #[cfg(not(target_arch = "wasm32"))]
    fn tiled_exact_display(&mut self, options: &RenderOptions) -> Result<Option<Vec<u8>>, String> {
        crate::render_cancellation::checkpoint()?;
        if self.color_settings().is_some()
            || !self.integer_bucket_residency(options)
            || self.analytic_backdrop_requires_viewport(options)?
        {
            return Ok(None);
        }
        match self.assemble_tiled_frame_parts(options, None, TiledAssembly::Exact) {
            Ok((frame, visible_addresses)) => {
                if frame.exact_viewport {
                    return Ok(None);
                }
                // Completeness: a level that cannot hold every visible
                // address would assemble transparent holes. Compare the
                // composed tile count with the addresses this viewport needs
                // (recorded by the assembly pass) and keep the certified
                // viewport when they disagree.
                if visible_addresses != Some(frame.visible_tiles) {
                    return Ok(None);
                }
                crate::render_cancellation::checkpoint()?;
                Ok(Some(frame.rgba))
            }
            Err(error) if error == "PREVIEW_CANCELLED" => Err(error),
            Err(_) => Ok(None),
        }
    }
    fn recall_exact_viewport(&self, options: &RenderOptions) -> Option<Vec<u8>> {
        let key = ExactViewportKey::from_options(self.content_revision(), options)?;
        self.exact_viewports
            .iter()
            .rev()
            .find(|frame| frame.key == key)
            .map(|frame| frame.bytes.clone())
    }

    /// Scene effect facts for the current revision. Every frame-level walk
    /// that only asks "does this scene contain effects?" reads this instead
    /// of re-traversing the document. Refreshed when `geo_revision` moves;
    /// a dirty layout never publishes the scan, because resolving it can
    /// still change the authored graph without a revision bump.
    fn scene_features(&mut self) -> SceneFeatures {
        if !self.layout_dirty
            && let Some((revision, features)) = self.scene_features
            && revision == self.geo_revision
        {
            return features;
        }
        let features = self
            .doc
            .as_ref()
            .map_or_default(|doc| scan_scene_features(doc));
        if !self.layout_dirty {
            self.scene_features = Some((self.geo_revision, features));
        }
        features
    }
    fn cached_scene_features(&self) -> Option<SceneFeatures> {
        self.scene_features
            .filter(|(revision, _)| !self.layout_dirty && *revision == self.geo_revision)
            .map(|(_, features)| features)
    }
    /// Root cull classification depends on node transforms and sizes only,
    /// never the camera; cache it per revision and page. A dirty layout never
    /// publishes the scan, because resolving it can still rewrite the boxes.
    fn plain_roots_for(
        &mut self,
        page_id: &str,
    ) -> Option<std::sync::Arc<Vec<Option<crate::display_cull::PlainBox>>>> {
        if !self.layout_dirty
            && let Some((revision, page, roots)) = &self.plain_root_cache
            && *revision == self.geo_revision
            && page == page_id
        {
            return Some(std::sync::Arc::clone(roots));
        }
        let doc = self.doc.as_ref()?;
        let page = doc.pages.iter().find(|page| page.id == page_id)?;
        let roots = std::sync::Arc::new(crate::display_cull::classify(doc, &page.children));
        if !self.layout_dirty {
            self.plain_root_cache = Some((
                self.geo_revision,
                page_id.to_owned(),
                std::sync::Arc::clone(&roots),
            ));
        }
        Some(roots)
    }
    /// Page-level backdrop presence, cached per revision and page. False
    /// proves `export::visit_backdrops` emits nothing and every backdrop
    /// padding term is zero for this page.
    fn page_has_backdrop_effects(&mut self, page_id: &str) -> Result<bool, String> {
        if !self.layout_dirty
            && let Some((revision, page, backdrop)) = &self.analytic_backdrop_page
            && *revision == self.geo_revision
            && page == page_id
        {
            return Ok(*backdrop);
        }
        let doc = self
            .doc
            .as_ref()
            .ok_or("Load a document before rendering")?;
        let page = doc
            .pages
            .iter()
            .find(|page| page.id == page_id)
            .ok_or("Page not found")?;
        let mut pending: Vec<_> = page.children.iter().map(String::as_str).collect();
        let mut backdrop = false;
        while let Some(id) = pending.pop() {
            crate::render_cancellation::checkpoint()?;
            let node = &doc.nodes[id];
            if !node.visible || node.opacity <= 0. {
                continue;
            }
            if node.backdrop_effect().is_some() {
                backdrop = true;
                break;
            }
            pending.extend(node.render_children().iter().map(String::as_str));
        }
        if !self.layout_dirty {
            self.analytic_backdrop_page = Some((self.geo_revision, page_id.to_owned(), backdrop));
        }
        Ok(backdrop)
    }
    fn analytic_backdrop_requires_viewport(
        &mut self,
        options: &RenderOptions,
    ) -> Result<bool, String> {
        if options.raster_profile != crate::fidelity::RasterProfile::Analytic
            || options.interactive_effects
            || options.checkerboard
            || self.display_degrade
            || options.animation.is_some()
            || self.color_settings().is_some()
        {
            return Ok(false);
        }
        self.prepare_frame(options)?;
        self.resolve_layout_for_page(&options.page_id)?;
        self.page_has_backdrop_effects(&options.page_id)
    }
    fn remember_exact_viewport(
        &mut self,
        options: &RenderOptions,
        bytes: &[u8],
    ) -> Result<(), String> {
        self.store_exact_viewport(options, bytes, false)
    }
    fn store_exact_viewport(
        &mut self,
        options: &RenderOptions,
        bytes: &[u8],
        shifted: bool,
    ) -> Result<(), String> {
        let Some(key) = ExactViewportKey::from_options(self.content_revision(), options) else {
            return Ok(());
        };
        let expected = (options.width as usize)
            .saturating_mul(options.height as usize)
            .saturating_mul(4);
        if bytes.len() != expected || expected == 0 || expected > EXACT_VIEWPORT_BYTES {
            return Ok(());
        }
        let staged = if crate::render_cancellation::is_cancellable() {
            // A cancellable copy must fit beside the last valid frames until
            // the final checkpoint. When it cannot, return the rendered bytes
            // without publishing a cache entry.
            if self.exact_viewport_bytes().saturating_add(expected) > EXACT_VIEWPORT_BYTES {
                return Ok(());
            }
            let staged = bytes.to_vec();
            crate::render_cancellation::checkpoint()?;
            Some(staged)
        } else {
            None
        };
        if let Some(slot) = self
            .exact_viewports
            .iter_mut()
            .find(|frame| frame.key == key)
        {
            slot.shifted = shifted;
            if let Some(staged) = staged {
                slot.bytes = staged;
            } else {
                slot.bytes.clear();
                slot.bytes.extend_from_slice(bytes);
            }
            return Ok(());
        }
        // Consecutive backdrop pans need one stable origin and the latest
        // shifted frame. A round trip can then copy the original exact pixels
        // instead of rasterising its expensive trailing edge again. Change
        // slots only after the cancellable copy has passed its last fence.
        if shifted
            && let [origin, recent] = self.exact_viewports.as_slice()
            && !origin.shifted
            && recent.shifted
            && integer_pan_delta(
                &origin.key,
                origin.bytes.len(),
                options,
                key.revision,
                expected,
            )
            .is_some()
        {
            self.exact_viewports.pop();
        }
        while !self.exact_viewports.is_empty()
            && (self.exact_viewports.len() >= EXACT_VIEWPORT_LIMIT
                || self.exact_viewport_bytes().saturating_add(expected) > EXACT_VIEWPORT_BYTES)
        {
            self.exact_viewports.remove(0);
        }
        self.exact_viewports.push(ExactViewport {
            key,
            shifted,
            bytes: staged.unwrap_or_else(|| bytes.to_vec()),
        });
        Ok(())
    }
    fn exact_viewport_bytes(&self) -> usize {
        self.exact_viewports
            .iter()
            .map(|frame| frame.bytes.len())
            .sum()
    }
    fn pan_tile_admitted(options: &RenderOptions, bytes: &[u8]) -> bool {
        let pixels = (options.width as usize).saturating_mul(options.height as usize);
        !options.checkerboard
            && options.pixel_preview.is_none()
            && options.animation.is_none()
            && !options.interactive_effects
            && pixels > 0
            && bytes.len() == pixels.saturating_mul(4)
            && bytes.len() <= PAN_TILE_MAX_FRAME
    }
    pub(crate) fn recall_pan_tile(
        &self,
        options: &RenderOptions,
    ) -> Option<(Vec<u8>, &'static str)> {
        let key = ExactViewportKey::from_options(self.content_revision(), options)?;
        self.pan_tiles
            .iter()
            .rev()
            .find(|tile| tile.key == key)
            .map(|tile| (tile.bytes.clone(), tile.mode))
    }
    pub(crate) fn remember_pan_tile(
        &mut self,
        options: &RenderOptions,
        bytes: &[u8],
        mode: &'static str,
    ) {
        if !Self::pan_tile_admitted(options, bytes) {
            return;
        }
        let Some(key) = ExactViewportKey::from_options(self.content_revision(), options) else {
            return;
        };
        if let Some(index) = self.pan_tiles.iter().position(|tile| tile.key == key) {
            let mut tile = self.pan_tiles.remove(index);
            tile.bytes.clear();
            tile.bytes.extend_from_slice(bytes);
            tile.mode = mode;
            self.pan_tiles.push(tile);
            return;
        }
        let mut used: usize = self.pan_tiles.iter().map(|tile| tile.bytes.len()).sum();
        while !self.pan_tiles.is_empty()
            && (self.pan_tiles.len() >= PAN_TILE_LIMIT
                || used.saturating_add(bytes.len()) > PAN_TILE_BYTES)
        {
            used = used.saturating_sub(self.pan_tiles.remove(0).bytes.len());
        }
        if self.pan_tiles.len() >= PAN_TILE_LIMIT
            || used.saturating_add(bytes.len()) > PAN_TILE_BYTES
        {
            return;
        }
        self.pan_tiles.push(PanTile {
            key,
            bytes: bytes.to_vec(),
            mode,
        });
    }
    /// Analytic cameras that can keep an exact viewport, including a fractional
    /// phase. Checkerboards stay on their own sampling. A screen-anchored grid
    /// is cached but never translated. The phase itself may be fractional;
    /// only the delta between two retained cameras has to be a whole device pixel.
    fn analytic_exact_display(&self, options: &RenderOptions) -> bool {
        if options.raster_profile != crate::fidelity::RasterProfile::Analytic
            || !options.view.x.is_finite()
            || !options.view.y.is_finite()
        {
            return false;
        }
        let mut phase = options.clone();
        phase.view.x = 0.;
        phase.view.y = 0.;
        self.integer_bucket_residency(&phase)
    }
    fn pan_repaint_halo(&self, zoom: f64) -> Option<i32> {
        self.pan_edge_halo(zoom, true)
    }
    /// `include_backdrop` keeps every backdrop outset, including readers far
    /// from the moved edge. The translation halo starts without those and
    /// adds only the readers that actually touch the exposed band.
    fn pan_edge_halo(&self, zoom: f64, include_backdrop: bool) -> Option<i32> {
        let doc = self.doc.as_ref()?;
        if doc.color_management.is_some() || !zoom.is_finite() || zoom <= 0. {
            return None;
        }
        // No visible effect anywhere leaves the base one-pixel halo intact for
        // every node, which is the loop's result without walking the document.
        if self
            .cached_scene_features()
            .is_some_and(|features| !features.visible_effects)
        {
            return Some(1);
        }
        let mut halo = 1.0f64;
        for node in doc.nodes.values() {
            if !node.visible {
                continue;
            }
            let mut outset = node.effect_outset(zoom);
            if !include_backdrop {
                for effect in &node.effects {
                    if effect.visible && effect.sketch_backdrop {
                        outset -= effect.backdrop_outset(zoom);
                    }
                }
            }
            if !outset.is_finite() || outset > 256. {
                return None;
            }
            halo = halo.max(outset.max(0.));
        }
        let halo = halo.ceil() as i32;
        (1..=256).contains(&halo).then_some(halo)
    }
    /// Device pixels that must be repainted for an integer pan to match a full
    /// frame. Backdrop readers that touch the moved edge widen the band by
    /// their own support. An unbounded or viewport-sized reach returns `None`
    /// and the caller paints the whole frame.
    pub fn pan_translation_halo(
        &mut self,
        options: &RenderOptions,
        dx: i32,
        dy: i32,
    ) -> Result<Option<i32>, String> {
        if dx == 0 && dy == 0 {
            return Ok(None);
        }
        if !self.analytic_backdrop_requires_viewport(options)? {
            return Ok(self.pan_repaint_halo(options.view.zoom));
        }
        // Distant backdrop readers do not change the overlap. Start from
        // ordinary effect support and widen only for readers that touch it.
        let Some(base) = self.pan_edge_halo(options.view.zoom, false) else {
            return Ok(None);
        };
        let Some(doc) = self.doc.as_ref() else {
            return Ok(None);
        };
        let Some(page) = doc.pages.iter().find(|page| page.id == options.page_id) else {
            return Ok(None);
        };
        let camera = Transform([
            options.view.zoom,
            0.,
            0.,
            options.view.zoom,
            options.view.x,
            options.view.y,
        ]);
        let mut backdrops = Vec::new();
        crate::export::visit_backdrops(doc, &page.children, camera, false, |bounds, support| {
            if !bounds.empty() && support.is_finite() && support >= 0. {
                backdrops.push((bounds, support));
            }
        })?;
        let mut halo = base;
        let mut accounted = vec![false; backdrops.len()];
        for _ in 0..8 {
            let mut next = halo;
            let mut grew = false;
            let rects = pan_repaint_rects(options.width, options.height, dx, dy, halo);
            for (index, (bounds, support)) in backdrops.iter().enumerate() {
                if accounted[index] {
                    continue;
                }
                let reached = support.ceil();
                if reached > 256. {
                    return Ok(None);
                }
                let support_px = reached as i32;
                let influence = bounds.expand(support_px);
                let touches = rects.iter().any(|(x, y, w, h)| {
                    influence
                        .checked_intersect(Rect::new(*x as i32, *y as i32, *w, *h))
                        .is_some_and(|hit| !hit.empty())
                });
                if !touches {
                    continue;
                }
                accounted[index] = true;
                grew = true;
                let reach = halo.saturating_add(support_px);
                if dx != 0 {
                    let Some(right) = influence.checked_right() else {
                        return Ok(None);
                    };
                    let edge = if dx > 0 {
                        right.max(0)
                    } else {
                        options.width as i32 - influence.x
                    };
                    next = next.max(reach.min(edge.max(0)));
                }
                if dy != 0 {
                    let Some(bottom) = influence.checked_bottom() else {
                        return Ok(None);
                    };
                    let edge = if dy > 0 {
                        bottom.max(0)
                    } else {
                        options.height as i32 - influence.y
                    };
                    next = next.max(reach.min(edge.max(0)));
                }
            }
            if next > 256 {
                return Ok(None);
            }
            if !grew || next == halo {
                break;
            }
            halo = next;
        }
        Ok((1..=256).contains(&halo).then_some(halo))
    }
    /// Bound each possible integer shift by the actual work of both edge strips.
    fn pan_repair(
        &mut self,
        options: &RenderOptions,
        dx: i32,
        dy: i32,
    ) -> Result<Option<PanRepair>, String> {
        let Some(halo) = self.pan_translation_halo(options, dx, dy)? else {
            return Ok(None);
        };
        let rects = pan_repaint_rects(options.width, options.height, dx, dy, halo);
        let pixels = rects
            .iter()
            .map(|&(_, _, w, h)| u64::from(w) * u64::from(h))
            .sum::<u64>();
        let frame_pixels = u64::from(options.width) * u64::from(options.height);
        Ok((pixels > 0 && pixels.saturating_mul(2) <= frame_pixels)
            .then_some(PanRepair { pixels, rects }))
    }

    fn shift_exact_pan(&mut self, options: &RenderOptions) -> Result<Option<Vec<u8>>, String> {
        if options.grid {
            return Ok(None);
        }
        let revision = self.content_revision();
        let expected = (options.width as usize)
            .saturating_mul(options.height as usize)
            .saturating_mul(4);
        if expected == 0 || expected > EXACT_VIEWPORT_BYTES {
            return Ok(None);
        }
        // 0 = exact viewport slot, 1 = pan-tile slot.
        let mut best: Option<(u8, usize, i32, i32, i32)> = None;
        let consider = |best: &mut Option<(u8, usize, i32, i32, i32)>,
                        kind: u8,
                        index: usize,
                        key: &ExactViewportKey,
                        byte_len: usize| {
            let Some((dx_i, dy_i, score)) =
                integer_pan_delta(key, byte_len, options, revision, expected)
            else {
                return;
            };
            if best
                .as_ref()
                .is_none_or(|(_, _, _, _, previous)| score < *previous)
            {
                *best = Some((kind, index, dx_i, dy_i, score));
            }
        };
        for (index, frame) in self.exact_viewports.iter().enumerate() {
            consider(&mut best, 0, index, &frame.key, frame.bytes.len());
        }
        for (index, tile) in self.pan_tiles.iter().enumerate() {
            consider(&mut best, 1, index, &tile.key, tile.bytes.len());
        }
        let Some((kind, index, dx, dy, _)) = best else {
            return Ok(None);
        };
        // A shorter translation can expose a much wider filter halo than
        // the same destination reached from the other end of a pan. Price
        // both certified sources by the actual device bands to repaint.
        let mut chosen = self
            .pan_repair(options, dx, dy)?
            .map(|repair| (kind, index, dx, dy, repair));
        if kind == 0 && self.exact_viewports.len() == 2 && self.exact_viewports[1].shifted {
            let other = 1 - index;
            let frame = &self.exact_viewports[other];
            if let Some((ox, oy, _)) =
                integer_pan_delta(&frame.key, frame.bytes.len(), options, revision, expected)
                && (ox.signum() != dx.signum() || oy.signum() != dy.signum())
                && let Some(repair) = self.pan_repair(options, ox, oy)?
                && chosen
                    .as_ref()
                    .is_none_or(|(_, _, _, _, prior)| repair.pixels < prior.pixels)
            {
                chosen = Some((0, other, ox, oy, repair));
            }
        }
        let Some((kind, index, dx, dy, repair)) = chosen else {
            return Ok(None);
        };
        let rects = repair.rects;
        // Shift one working copy in place. Keep the source slot live until
        // the replacement commits, including when strip work is cancelled.
        let mut shifted = if kind == 0 {
            self.exact_viewports[index].bytes.clone()
        } else {
            self.pan_tiles[index].bytes.clone()
        };
        if !shift_viewport_bytes_in_place(&mut shifted, options.width, options.height, dx, dy) {
            return Ok(None);
        }
        // The exposed strip is not the document. Keep the full-frame layer
        // count the status chip already showed for this revision.
        let frame_stats = self.stats.clone();
        for (x, y, w, h) in rects {
            let packed = match self.render_device_rect(options, x, y, w, h) {
                Ok(packed) => packed,
                Err(error) => {
                    self.stats = frame_stats;
                    return Err(error);
                }
            };
            if !copy_packed_rect(&mut shifted, options.width, x, y, w, h, &packed) {
                self.stats = frame_stats;
                return Ok(None);
            }
        }
        self.stats = frame_stats;
        crate::render_cancellation::checkpoint()?;
        Ok(Some(shifted))
    }
    /// Safety gates shared by the exact viewport cache. Camera phase and
    /// bucket membership decide whether a caller may use the cache; this
    /// helper only answers whether the frame is eligible at all.
    fn exact_viewport_residency(&self, options: &RenderOptions) -> bool {
        // File-backed image rows share an in-flight read budget. Keep their
        // exact viewport path until tile workers can share that admission.
        #[cfg(not(target_arch = "wasm32"))]
        if self.images.source.is_some() {
            return false;
        }
        if self.display_degrade
            || options.pixel_preview.is_some()
            || options.animation.is_some()
            || self.animation_sample.is_some()
            || options.checkerboard
            || options.interactive_effects
        {
            return false;
        }
        if !matches!(
            options.raster_profile,
            crate::fidelity::RasterProfile::Analytic
                | crate::fidelity::RasterProfile::FigmaSubpixel
        ) {
            return false;
        }
        if !options.view.x.is_finite()
            || !options.view.y.is_finite()
            || !options.view.zoom.is_finite()
            || options.view.zoom <= 0.
        {
            return false;
        }
        options.width > 0
            && options.height > 0
            && options.width <= 8192
            && options.height <= 8192
            && u64::from(options.width) * u64::from(options.height) <= 8_388_608
    }
    fn integer_bucket_residency(&self, options: &RenderOptions) -> bool {
        self.exact_viewport_residency(options)
            // `fract` of an integer is signed zero, which compares equal to 0.
            && options.view.x.fract() == 0.
            && options.view.y.fract() == 0.
            && options.view.zoom == crate::tile_stack::exact_bucket_scale(options.view.zoom)
    }
    /// Off-bucket analytic cameras that may enter the settled exact viewport
    /// cache. All sampling, animation, interaction, file-source and frame-size
    /// gates remain those of `exact_viewport_residency`.
    fn off_bucket_analytic_exact_display(&self, options: &RenderOptions) -> bool {
        options.raster_profile == crate::fidelity::RasterProfile::Analytic
            && options.view.zoom != crate::tile_stack::exact_bucket_scale(options.view.zoom)
            && self.exact_viewport_residency(options)
    }
    /// Full-viewport render that does not read or write tile residency.
    /// Pixel oracles use this so a retained display cannot confirm itself.
    pub fn render_unretained(&mut self, options: &RenderOptions) -> Result<Vec<u8>, String> {
        if self
            .doc
            .as_ref()
            .is_some_and(|d| d.color_management.is_some())
        {
            let settings = self
                .doc
                .as_ref()
                .and_then(|d| d.color_management)
                .ok_or("Missing color settings")?;
            let linear = if options.interactive_effects {
                self.render_managed_interactive(options)?
            } else {
                self.render_linear(options)?
            };
            let transform = settings.prepare_output(Default::default());
            return Ok(linear
                .into_iter()
                .flat_map(|p| {
                    transform
                        .apply(p)
                        .map(|v| (v.clamp(0., 1.) * 255.).round_ties_even() as u8)
                })
                .collect());
        }
        self.prepare_frame(options)?;
        self.resolve_layout_for_page(&options.page_id)?;
        if options.pixel_preview.is_some() {
            let plan = crate::preview::plan(options)?;
            let source = self.render_unretained(&plan.source)?;
            return Ok(crate::preview::resample(&source, &plan));
        }
        if options.raster_profile != crate::fidelity::RasterProfile::Analytic {
            if options.width == 0
                || options.height == 0
                || options.width > 8192
                || options.height > 8192
                || u64::from(options.width) * u64::from(options.height) > 8_388_608
            {
                return Err("Invalid Figma render size".into());
            }
            let coherent = self
                .doc
                .as_ref()
                .is_some_and(|doc| crate::fidelity::coherent_samples(doc, options));
            let mut frame_stats = Stats::default();
            let mut result = vec![0; options.width as usize * options.height as usize * 4];
            // Bound source tiles, not only output tiles: Figma renders at 2x.
            // A 512px output tile otherwise allocates 1024px sample planes,
            // exhausting the unchanged 256 MiB budget for a simple glass layer.
            let tile_side = if options.raster_profile.is_export() {
                256
            } else {
                512
            };
            for y in (0..options.height).step_by(tile_side as usize) {
                for x in (0..options.width).step_by(tile_side as usize) {
                    let w = (options.width - x).min(tile_side);
                    let h = (options.height - y).min(tile_side);
                    let tile = self.export_tile(options, coherent, x, y, w, h)?;
                    frame_stats.accumulate(&self.stats);
                    for row in 0..h as usize {
                        let dst = ((y as usize + row) * options.width as usize + x as usize) * 4;
                        result[dst..dst + w as usize * 4].copy_from_slice(
                            &tile[row * w as usize * 4..(row + 1) * w as usize * 4],
                        );
                    }
                }
            }
            self.stats = frame_stats;
            return Ok(result);
        }
        self.render_scene(options)
    }
    fn render_scene(&mut self, options: &RenderOptions) -> Result<Vec<u8>, String> {
        Ok(self.render_scene_inner(options, false)?.remove(0))
    }
    fn render_scene_inner(
        &mut self,
        options: &RenderOptions,
        synchronized: bool,
    ) -> Result<Vec<Vec<u8>>, String> {
        self.render_scene_inner_at(
            options,
            synchronized,
            Rect::new(0, 0, options.width, options.height),
            0,
        )
    }
    fn render_scene_inner_at(
        &mut self,
        options: &RenderOptions,
        synchronized: bool,
        viewport: Rect,
        extra_halo: i32,
    ) -> Result<Vec<Vec<u8>>, String> {
        Ok(self
            .render_surfaces_at(options, synchronized, viewport, extra_halo)?
            .iter()
            .map(|s| s.rgba8(viewport))
            .collect())
    }
    fn render_surfaces_at(
        &mut self,
        options: &RenderOptions,
        synchronized: bool,
        viewport: Rect,
        extra_halo: i32,
    ) -> Result<Vec<Surface>, String> {
        self.render_surfaces_with_budget(
            options,
            synchronized,
            viewport,
            extra_halo,
            Budget::new(COMPOSITING_BYTES),
        )
    }
    fn render_surfaces_with_budget(
        &mut self,
        options: &RenderOptions,
        synchronized: bool,
        viewport: Rect,
        extra_halo: i32,
        budget: Budget,
    ) -> Result<Vec<Surface>, String> {
        self.render_surfaces_budget_plan(
            options,
            synchronized,
            viewport,
            ExportPadding::Extra(extra_halo),
            budget,
            None,
            false,
        )
    }
    fn render_surfaces_budget_plan(
        &mut self,
        options: &RenderOptions,
        synchronized: bool,
        viewport: Rect,
        padding: ExportPadding,
        budget: Budget,
        plan: Option<&mut CpuFramePlan>,
        use_pose_prefix: bool,
    ) -> Result<Vec<Surface>, String> {
        // The ledger clone shares the budget's usage Arc, so pressure events
        // stay observable even when the render below fails and returns early.
        let ledger_budget = budget.clone();
        // Account for pixels that predate this frame alongside its allocations.
        let _resident = if use_pose_prefix {
            let bytes = self.pose_prefix.as_ref().map_or(0, |prefix| prefix.bytes);
            Some(budget.reserve(bytes, 1, false)?)
        } else {
            None
        };
        let result = self.render_surfaces_planned(
            options,
            synchronized,
            viewport,
            padding,
            budget,
            true,
            plan,
            use_pose_prefix,
        );
        let ledger_usage = ledger_budget.usage();
        self.scene_peak_bytes = self.scene_peak_bytes.max(ledger_usage.peak_bytes);
        self.budget_rejections += ledger_usage.rejections;
        if ledger_usage.rejections > 0 {
            self.last_rejection = Some((
                ledger_usage.last_rejection_requested_bytes,
                ledger_usage.last_rejection_live_bytes,
            ));
        }
        result
    }
    #[cfg(test)]
    fn render_surfaces_regions(
        &mut self,
        options: &RenderOptions,
        synchronized: bool,
        viewport: Rect,
        extra_halo: i32,
        budget: Budget,
        regional: bool,
    ) -> Result<Vec<Surface>, String> {
        self.render_surfaces_planned(
            options,
            synchronized,
            viewport,
            ExportPadding::Extra(extra_halo),
            budget,
            regional,
            None,
            false,
        )
    }
    fn render_surfaces_planned(
        &mut self,
        options: &RenderOptions,
        synchronized: bool,
        viewport: Rect,
        padding: ExportPadding,
        budget: Budget,
        regional: bool,
        plan: Option<&mut CpuFramePlan>,
        use_pose_prefix: bool,
    ) -> Result<Vec<Surface>, String> {
        self.false_half_fixes.clear();
        let (extra_halo, required) = match padding {
            ExportPadding::Extra(value) => (value, None),
            ExportPadding::Required(rect) => (0, Some(rect)),
        };
        let coverage_compatible =
            options.raster_profile != crate::fidelity::RasterProfile::Analytic;
        let compatible = coverage_compatible
            && self
                .doc
                .as_ref()
                .is_none_or(|d| d.color_management.is_none());
        self.resolve_layout_for_page(&options.page_id)?;
        if options.width == 0
            || options.height == 0
            || options.width > 8192
            || options.height > 8192
            || options.width as u64 * options.height as u64 > 8_388_608
            || ![options.view.x, options.view.y, options.view.zoom]
                .into_iter()
                .all(f64::is_finite)
            || !(0.001..=MAX_CANVAS_SAMPLE_SCALE).contains(&options.view.zoom)
        {
            return Err("Invalid render size or view".into());
        }
        // One cached per-revision scan replaces the effect-presence, zoom and
        // extended-target walks that each used to traverse every node.
        let scene = self.scene_features();
        let cached_plain_roots = if plan.is_none() {
            self.plain_roots_for(&options.page_id)
        } else {
            None
        };
        let doc = self
            .doc
            .as_ref()
            .ok_or("Load a document before rendering")?;
        let page = doc
            .pages
            .iter()
            .find(|p| p.id == options.page_id)
            .ok_or("Page not found")?;
        let camera = Transform([
            options.view.zoom,
            0.,
            0.,
            options.view.zoom,
            options.view.x,
            options.view.y,
        ]);
        self.stats = Stats::default();
        let coherent = synchronized && coverage_compatible;
        let tile_halo;
        let (halo, zoom_result, mut geometry) = match plan {
            Some(frame) => {
                let (analysis, geometry) =
                    frame.analysis(doc, &page.children, camera, coherent, &self.fonts)?;
                (
                    &analysis.halo,
                    analysis.zoom_guard(
                        doc,
                        &page.children,
                        viewport.expand(extra_halo),
                        camera,
                        &self.fonts,
                    ),
                    Some(geometry),
                )
            }
            None => {
                // Without any visible effect the page halo is zero and no
                // surface is concealed, and `has_zoom` cannot find a camera
                // source. Both walks are skipped on that proof.
                tile_halo = if scene.visible_effects {
                    PageHalo::build(doc, &page.children, camera, coherent)?
                } else {
                    PageHalo {
                        pixels: 0,
                        concealed: HashSet::new(),
                    }
                };
                let zoom = if scene.zoom {
                    crate::zoom_support::scene_guard(
                        doc,
                        &page.children,
                        camera,
                        viewport.expand(extra_halo),
                        &self.fonts,
                    )
                } else {
                    Ok(None)
                };
                (&tile_halo, zoom, None)
            }
        };
        let guard = required.unwrap_or_else(|| viewport.expand(extra_halo + halo.pixels));
        let zoom_guard = match zoom_result {
            Ok(guard) => guard,
            Err(error) if self.display_degrade && display_pressure(&error) => None,
            Err(error) => return Err(error),
        };
        let guard = zoom_guard.map_or(guard, |z| guard.union(z));
        let prepare_guard = self.degrade_prepare_guard(options).unwrap_or(guard);
        let pose_view = (
            options.view.x.to_bits(),
            options.view.y.to_bits(),
            options.view.zoom.to_bits(),
        );
        let pose_guard = (
            prepare_guard.x,
            prepare_guard.y,
            prepare_guard.w,
            prepare_guard.h,
        );
        let pose_reuse = !self.display_degrade
            && self.animation_sample.is_none()
            && options.animation.is_none()
            && crate::pose_geometry::reuse_enabled();
        let mut prepared = HashMap::new();
        if self.display_degrade {
            if let Some(cache) = self.degrade_prepared.take() {
                if self
                    .degrade_frame
                    .as_ref()
                    .is_some_and(|frame| frame.epoch == cache.epoch)
                    && cache.guard == prepare_guard
                {
                    prepared = cache.map;
                }
            }
        } else if pose_reuse {
            prepared = self.cpu_geometry.take_prepared(
                self.geo_revision,
                &options.page_id,
                pose_view,
                pose_guard,
                coverage_compatible,
            );
        }
        let epoch = self.degrade_frame.as_ref().map(|frame| frame.epoch);
        // Plain offscreen leaves match the early geometry reject. Skipping
        // them avoids a map entry and a later paint lookup per hidden layer.
        // Frame plans keep the established per-tile geometry cache.
        let plain_roots = if geometry.is_none() {
            cached_plain_roots
        } else {
            None
        };
        self.line_basis.sweep(&self.paths);
        let mut draw_root = vec![true; page.children.len()];
        for (index, root) in page.children.iter().enumerate() {
            if plain_roots
                .as_ref()
                .and_then(|roots| roots.get(index))
                .and_then(|plain| plain.as_ref())
                .is_some_and(|plain| {
                    crate::display_cull::outside_guard(plain, camera, prepare_guard)
                })
            {
                draw_root[index] = false;
                self.stats.culled += 1;
                continue;
            }
            let context = (
                doc as &Document,
                &self.fonts,
                prepare_guard,
                coverage_compatible,
            );
            if let Some(cache) = geometry.as_deref_mut() {
                crate::geometry_snapshot::prepare_cpu_frame_geometry(
                    root,
                    camera,
                    context,
                    &mut self.paths,
                    &mut self.local_strokes,
                    &mut prepared,
                    &mut self.stats.path_segments,
                    cache,
                    Some(&mut self.line_basis),
                )?;
            } else {
                crate::geometry_snapshot::prepare_node_geometry_with_lines(
                    root,
                    camera,
                    context,
                    &mut self.paths,
                    &mut self.local_strokes,
                    &mut prepared,
                    &mut self.stats.path_segments,
                    Some(&mut self.line_basis),
                )?;
            }
        }
        if let Some(cache) = geometry.as_deref_mut() {
            cache.retire_if_finished();
        }
        // Expand before clipping so offscreen content can contribute to filters.
        let max_halo = prepared
            .iter()
            .map(|(id, prepared_node)| {
                doc.nodes
                    .get(id)
                    .map(|node| effect_halo_in_view(doc, node, prepared_node, viewport))
                    .unwrap_or(0)
            })
            .max()
            .unwrap_or(0);
        let mut used_halo = if required.is_some() {
            0
        } else {
            max_halo.saturating_add(extra_halo)
        };
        if used_halo > 2048 {
            if self.display_degrade {
                used_halo = fitted_display_halo(viewport, 2048);
            } else if zoom_guard.is_none() {
                return Err("Combined filter dependency halo exceeds 2048 device pixels".into());
            }
        } else if self.display_degrade {
            used_halo = fitted_display_halo(viewport, used_halo);
        }
        let mut extent = required
            .or(zoom_guard)
            .unwrap_or_else(|| viewport.expand(used_halo));
        if zoom_guard.is_some()
            && [
                viewport.x - extent.x,
                viewport.y - extent.y,
                extent.right() - viewport.right(),
                extent.bottom() - viewport.bottom(),
            ]
            .into_iter()
            .max()
            .unwrap_or(0)
                > 2048
        {
            if self.display_degrade {
                extent = viewport.expand(fitted_display_halo(viewport, 2048));
            } else {
                return Err(
                    "Combined zoom source dependency halo exceeds 2048 device pixels".into(),
                );
            }
        }
        // Target, layer, filter and shadow each need a surface. A halo that
        // scales with zoom can ask for more than the 256 MiB ledger even when
        // the effect itself is still visible. Fit the halo to that ledger
        // instead of failing the frame or dropping the effect.
        let slot = std::mem::size_of::<Pixel>() as u64;
        let pixels = u64::from(extent.w).saturating_mul(u64::from(extent.h));
        // Shrinking this halo clips filter support. Do it only when the page
        // target itself must carry that support. Shadow layers use a tighter
        // rect and must keep the uncropped content.
        let extended_target = scene.extended_target;
        // The only root paints directly into its clip on transparent planes.
        // Outside its coverage the backdrop is transparent for every sample,
        // so those target texels need no storage even with a large filter halo.
        let clipped_export_target = if extended_target
            && compatible
            && coherent
            && options.raster_profile.is_device_export()
            && options.transparent
            && !self.display_degrade
        {
            clipped_opaque_frame(doc, &page.children)
                .and_then(|frame| prepared.get(&frame.id).map(|p| p.fill_program_bounds))
        } else {
            None
        };
        let oversized = extended_target
            && zoom_guard.is_none()
            && clipped_export_target.is_none()
            && pixels.saturating_mul(slot).saturating_mul(4) > COMPOSITING_BYTES as u64;
        if oversized && required.is_some() {
            return Err("Compositing memory budget exceeded".into());
        }
        let regional_glass = oversized
            && !coverage_compatible
            && !synchronized
            && !self.display_degrade
            && doc.color_management.is_none()
            && regional_glass_page(doc, &page.children);
        if oversized && !regional_glass {
            used_halo = fitted_display_halo(viewport, used_halo);
            extent = viewport.expand(used_halo);
        }
        // The linear caller consumes only viewport pixels. A single normal,
        // unpainted root isolates its children on transparent planes, so its
        // constant page background need not occupy four halo-sized allocations
        // during the entire descendant traversal.
        let isolated_root = if geometry.is_some()
            && synchronized
            && doc.color_management.is_some()
            && !options.grid
            && !options.checkerboard
            && extent.pixels() <= 16_777_216
        {
            match page.children.as_slice() {
                [id] => doc.nodes.get(id).filter(|n| {
                    n.visible
                        && n.opacity == 1.
                        && n.blend == "normal"
                        && matches!(n.kind.as_str(), "frame" | "group")
                        && !n.clip
                        && !n.mask
                        && n.boolean_operation.is_none()
                        && !n.render_children().is_empty()
                        && doc.mask_child(n).is_none()
                        && n.fills.iter().all(|p| !p.visible)
                        && !crate::individual_stroke::node_has_visible_stroke(n)
                        && n.effects.iter().all(|e| !e.visible)
                        && !prepared[id].bounds.intersect(extent).empty()
                }),
                _ => None,
            }
        } else {
            None
        };
        let prefix_view = PrefixView {
            viewport,
            extent,
            x: options.view.x.to_bits(),
            y: options.view.y.to_bits(),
            zoom: options.view.zoom.to_bits(),
            width: options.width,
            height: options.height,
            transparent: options.transparent,
            grid: options.grid,
            checkerboard: options.checkerboard,
            interactive: options.interactive_effects,
            compatible,
            profile: options.raster_profile,
        };
        let sketch_reduced_group = match page.children.as_slice() {
            [id] if self.images.sketch_png_footprint => doc.nodes.get(id).filter(|node| {
                node.kind == "group"
                    && node.blend == "normal"
                    && node.opacity == 1.
                    && crate::interop::sketch_binding(doc, node, "sketchSourceGroup")
                        == Some("true")
            }),
            _ => None,
        };
        let mut painter = Painter {
            concealed_glass: &halo.concealed,
            doc,
            parents: self.render_index.as_ref().map(|index| &index.parents),
            prepared: &prepared,
            images: &mut self.images,
            image_planes: &mut self.image_planes,
            stats: &mut self.stats,
            budget,
            extent,
            viewport,
            compatible,
            coverage_compatible,
            profile: options.raster_profile,
            interactive_effects: options.interactive_effects,
            display_degrade: self.display_degrade,
            sketch_reduced_group,
            clipped_export_target: clipped_export_target.is_some(),
            png_region: self.rendering_png_region,
            png_frame: self.png_frame,
            // PNG export already samples the flush frame's outside tap. The
            // Figma profile's direct render used the clamped capture and kept
            // that edge at alpha 255. Software export stays on its PNG gate.
            flush_backdrop_frame: (compatible
                && (options.raster_profile.is_device_export()
                    || (self.rendering_png_region && options.raster_profile.is_export())))
            .then(|| match page.children.as_slice() {
                [id] => doc.nodes.get(id).filter(|n| {
                    n.kind == "frame"
                        && !n.clip
                        && !n.mask
                        && n.visible
                        && n.opacity == 1.
                        && n.blend == "normal"
                        && prepared
                            .get(id)
                            .is_some_and(|p| p.matrix.0[1] == 0. && p.matrix.0[2] == 0.)
                }),
                _ => None,
            })
            .flatten(),
            compact_export_groups: required.is_some(),
            sample: None,
            post_byte_opacity: None,
            raster_workspace: RasterWorkspace::default(),
            pose_prefix: self
                .pose_prefix
                .as_mut()
                .filter(|_| use_pose_prefix && !self.display_degrade && !synchronized),
            settled_cuts: Arc::clone(&self.settled_cuts),
            prefix_view,
            prefix_allocations: Vec::new(),
            false_half_fixes: Vec::new(),
            inherited_tints: Vec::new(),
            regional_classes: std::cell::RefCell::new(HashMap::new()),
        };
        let mut needed = viewport;
        let mut outputs = Vec::new();
        let mut root_capture = None;
        if !synchronized {
            outputs.reserve(page.children.len());
            // Reverse paint order: earlier layers must retain every input read
            // by later backdrop consumers, not merely their own visible output.
            // Hidden plain leaves were not prepared; they add no backdrop input.
            for (index, root) in page.children.iter().enumerate().rev() {
                if !draw_root[index] {
                    outputs.push(Rect::default());
                    continue;
                }
                let output = if regional && painter.bounded_node(root) {
                    needed
                } else {
                    extent
                };
                if regional {
                    let (input, capture) = painter.backdrop_input(root, output)?;
                    needed = needed.union(input);
                    // Only a root can surrender the page target. A nested
                    // reader may still need its parent's expanded pixels.
                    if regional_glass
                        && output == viewport
                        && let Some(capture) = capture
                    {
                        root_capture = Some((index, capture));
                    }
                }
                outputs.push(output);
            }
        }
        let target_rect = if let Some(root) = isolated_root {
            prepared[&root.id].bounds.intersect(extent)
        } else if let Some(clip) = clipped_export_target {
            extent.intersect(clip)
        } else if regional_glass && regional {
            // Capture all rays, bilinear neighbours and Gaussian support.
            // Only the physical target is cropped, never the geometry domain.
            needed.intersect(extent)
        } else if extended_target {
            extent
        } else {
            viewport
        };
        let background = if options.transparent {
            Pixel::default()
        } else {
            crate::color::pixel(doc.color_management, &page.background, 1.)?
        };
        let mut target = if isolated_root.is_none() {
            Surface::new_in_filled(target_rect, background, &painter.budget)?
        } else {
            Surface::new_in(target_rect, &painter.budget)?
        };
        // Figma renders canvas chrome in the engine (its checkerboardStyle
        // shader family); this is the kernel tier of that contract —
        // screen-anchored 16px cells in the CSS tier's colors, painted under
        // content and skipped for transparent exports.
        if options.checkerboard && !options.transparent {
            let alt = crate::color::pixel(doc.color_management, "#eeeeee", 1.)?;
            let cell = if options.raster_profile.is_export() {
                32
            } else {
                16
            };
            // Row-level optimization: precompute y.div_euclid(cell) once per row
            for y in target.rect.y..target.rect.bottom() {
                let y_cell = y.div_euclid(cell);
                for x in target.rect.x..target.rect.right() {
                    // Inner loop only needs x.div_euclid(cell), saves ~50% divisions
                    if ((x.div_euclid(cell) ^ y_cell) & 1) == 0 {
                        continue;
                    }
                    let i = target.rect.index(x, y).expect("checker");
                    target.pixels[i] = alt;
                }
            }
        }
        if options.grid && !options.transparent && options.view.zoom > 0.13 {
            let spacing = 32. * options.view.zoom;
            // Row-level optimization: precompute dy and dy_sq once per row
            for y in target.rect.y..target.rect.bottom() {
                let dy = (y as f64 + 0.5 - options.view.y)
                    .rem_euclid(spacing)
                    .min((options.view.y - y as f64 - 0.5).rem_euclid(spacing));
                if dy > 1. {
                    continue;
                }
                let dy_sq = dy * dy; // Precompute for sqrt in inner loop
                for x in target.rect.x..target.rect.right() {
                    let dx = (x as f64 + 0.5 - options.view.x)
                        .rem_euclid(spacing)
                        .min((options.view.x - x as f64 - 0.5).rem_euclid(spacing));
                    // Use sqrt(dx^2 + dy^2) instead of hypot for better performance
                    let coverage = (1. - (dx * dx + dy_sq).sqrt()).clamp(0., 1.) as f32;
                    if coverage > 0. {
                        let i = target.rect.index(x, y).expect("grid");
                        target.pixels[i] = over(
                            background,
                            Pixel::rgba(0.65, 0.67, 0.73, coverage * 0.4),
                            "normal",
                        );
                    }
                }
            }
        }
        let rendered = if synchronized {
            let mut targets = vec![target];
            for _ in 1..4 {
                let mut next = painter.allocate(target_rect)?;
                next.pixels.clone_from_slice(&targets[0].pixels);
                targets.push(next);
            }
            let mut targets: [Surface; 4] =
                targets.try_into().map_err(|_| "Invalid target samples")?;
            if let Some(root) = isolated_root {
                painter.stats.nodes += 1;
                // Keep the same coverage/segment checks and child read domain
                // as node_bundle_with_outline. The root owns no paint or clip.
                let _fill = painter.rasterize_bundle(
                    &prepared[&root.id].fill,
                    target_rect,
                    root.fill_even_odd(),
                )?;
                painter.paint_siblings(root.render_children(), &mut targets, None, false, None)?;
                drop(_fill);
                let mut output = Vec::with_capacity(4);
                for mut plane in targets {
                    if target_rect.intersect(viewport) == viewport {
                        for y in viewport.y..viewport.bottom() {
                            let at = plane.rect.index(viewport.x, y).expect("covered viewport");
                            for p in &mut plane.pixels[at..at + viewport.w as usize] {
                                *p = crate::blend::over_mode(
                                    background,
                                    p.opacity(1.),
                                    crate::blend::BlendMode::Normal,
                                );
                            }
                        }
                        output.push(plane);
                    } else {
                        let mut result = painter.allocate(viewport)?;
                        result.pixels.fill(background);
                        result.composite_unmasked(&plane, "normal", 1.);
                        output.push(result);
                    }
                }
                self.false_half_fixes = std::mem::take(&mut painter.false_half_fixes);
                Ok(output)
            } else {
                if draw_root.iter().all(|draw| *draw) {
                    painter.paint_siblings(&page.children, &mut targets, None, false, None)?;
                } else {
                    let roots: Vec<String> = page
                        .children
                        .iter()
                        .enumerate()
                        .filter(|(index, _)| draw_root[*index])
                        .map(|(_, id)| id.clone())
                        .collect();
                    painter.paint_siblings(&roots, &mut targets, None, false, None)?;
                }
                self.false_half_fixes = std::mem::take(&mut painter.false_half_fixes);
                Ok(targets.into_iter().collect())
            }
        } else {
            for (index, (root, output)) in page
                .children
                .iter()
                .zip(outputs.into_iter().rev())
                .enumerate()
            {
                if !draw_root[index] {
                    continue;
                }
                // Reuse only an exact capture. A larger buffer would move
                // the Gaussian's transparent boundary; a smaller one clips it.
                let window = match root_capture {
                    Some((owner, capture))
                        if owner == index
                            && capture.input == target.rect
                            && target.rect != viewport =>
                    {
                        NodeWindow::OwnedBackdrop {
                            viewport,
                            samples: capture.samples,
                        }
                    }
                    _ if regional => NodeWindow::Regional(output),
                    _ => NodeWindow::Full,
                };
                painter.node_region(root, &mut target, None, window, extent, false)?;
            }
            self.false_half_fixes = std::mem::take(&mut painter.false_half_fixes);
            Ok(vec![target])
        };
        drop(painter);
        // Move the prepared table into the active cache after the paint
        // releases its borrow. A cancelled frame never retains its table.
        if pose_reuse {
            self.cpu_geometry.store(
                self.geo_revision,
                &options.page_id,
                pose_view,
                pose_guard,
                coverage_compatible,
                prepared,
            );
        } else if self.display_degrade
            && let Some(epoch) = epoch
        {
            self.degrade_prepared = Some(DegradePrepared {
                epoch,
                guard: prepare_guard,
                map: prepared,
            });
        }
        rendered
    }

    /// Normal display preserves full sampling and effects, including under
    /// compositing pressure. Resource errors are surfaced, never converted
    /// into an implicit single-plane or reduced-effect frame.
    fn render_managed_interactive(
        &mut self,
        options: &RenderOptions,
    ) -> Result<Vec<Pixel>, String> {
        let mut exact = options.clone();
        exact.interactive_effects = false;
        self.render_linear(&exact)
    }

    /// Explicit reference/reuse API. Normal display never selects this as an
    /// allocation-error fallback. The caller's requested raster/effect tier is
    /// retained; only exact-aligned cameras reuse cached pixels.
    pub fn render_linear_reused(&mut self, options: &RenderOptions) -> Result<Vec<Pixel>, String> {
        // Resampling a previously rasterised tile changes edge coverage. Keep
        // fractional cameras, animation, preview and screen-anchored chrome on
        // the exact path instead of silently lowering their fidelity.
        if options.pixel_preview.is_some()
            || options.animation.is_some()
            || self.animation_sample.is_some()
            || options.checkerboard
            || options.view.x.fract() != 0.
            || options.view.y.fract() != 0.
            || options.view.zoom != crate::tile_stack::exact_bucket_scale(options.view.zoom)
        {
            return self.render_linear(options);
        }
        self.prepare_frame(options)?;
        self.resolve_layout_for_page(&options.page_id)?;
        if self.color_settings().is_none() {
            return Err("Float rendering requires document color management".into());
        }
        if options.width == 0
            || options.height == 0
            || options.width > 8192
            || options.height > 8192
            || u64::from(options.width) * u64::from(options.height) > 8_388_608
        {
            return Err(format!(
                "Float frame exceeds 8192 per side / 8 million pixels (got {}x{})",
                options.width, options.height
            ));
        }
        let instruction = self.render_instruction_for(options)?;
        let level = instruction.level_scale;
        let zoom = options.view.zoom;
        let width = options.width as usize;
        let height = options.height as usize;
        let revision = self.geo_revision;
        // Page and colour identity matter even when content revision is equal.
        let identity = (
            instruction.page_id.clone(),
            instruction.options.clone(),
            instruction.color_space.clone(),
        );
        if self.linear_tiles_options.as_ref() != Some(&identity) {
            self.linear_tiles.clear();
            self.linear_tiles_order.clear();
            self.linear_tiles_options = Some(identity);
        }
        let side = 512usize;
        let level_index = crate::tiled_renderer::level_index_for_scale(level);
        let tile_world = f64::from(side as u32) / level;
        let addresses = crate::tile_stack::raster_addresses(
            instruction.viewport,
            level,
            crate::tile_level::LEVEL_TILE_LIMIT,
            [0., 0.],
        )?;
        let mut out = vec![Pixel::default(); width * height];
        for address in addresses {
            let key = (level_index, address);
            let cached = self
                .linear_tiles
                .get(&key)
                .filter(|(rev, _)| *rev == revision)
                .map(|(_, pixels)| Arc::clone(pixels));
            let pixels = if let Some(pixels) = cached {
                pixels
            } else {
                let mut tile_options = options.clone();
                tile_options.view = View {
                    x: -(address[0] as f64) * tile_world * level,
                    y: -(address[1] as f64) * tile_world * level,
                    zoom: level,
                };
                tile_options.width = side as u32;
                tile_options.height = side as u32;
                let pixels = Arc::new(self.linear_rect_pixels(
                    &tile_options,
                    0,
                    0,
                    side as u32,
                    side as u32,
                )?);
                self.linear_tiles
                    .insert(key, (revision, Arc::clone(&pixels)));
                pixels
            };
            // One LRU record per key, including a tile rebuilt at a new
            // revision. An old duplicate must not evict its replacement.
            self.linear_tiles_order.retain(|old| *old != key);
            self.linear_tiles_order.push(key);
            let wx = address[0] as f64 * tile_world;
            let wy = address[1] as f64 * tile_world;
            let dx0 = wx * zoom + options.view.x;
            let dy0 = wy * zoom + options.view.y;
            let dx = dx0.round() as i64;
            let dy = dy0.round() as i64;
            let x0 = dx.clamp(0, width as i64) as usize;
            let y0 = dy.clamp(0, height as i64) as usize;
            let x1 = (dx + side as i64).clamp(x0 as i64, width as i64) as usize;
            let y1 = (dy + side as i64).clamp(y0 as i64, height as i64) as usize;
            for row in y0..y1 {
                let src = ((row as i64 - dy) as usize) * side + (x0 as i64 - dx) as usize;
                let dst = row * width + x0;
                let span = x1 - x0;
                out[dst..dst + span].copy_from_slice(&pixels[src..src + span]);
            }
            // Assemble before eviction: a viewport can contain more than the
            // retained 24 tiles and must still present every visible pixel.
            while self.linear_tiles_order.len() > 24 {
                let evict = self.linear_tiles_order.remove(0);
                self.linear_tiles.remove(&evict);
            }
        }
        Ok(out)
    }

    pub fn render_linear(&mut self, options: &RenderOptions) -> Result<Vec<Pixel>, String> {
        self.prepare_frame(options)?;
        if self.doc.as_ref().and_then(|d| d.color_management).is_none() {
            return Err("Float rendering requires document color management".into());
        }
        if options.pixel_preview.is_some() {
            let plan = crate::preview::plan(options)?;
            let source = self.render_linear(&plan.source)?;
            return Ok(crate::preview::resample_linear(&source, &plan));
        }
        if options.width == 0
            || options.height == 0
            || options.width > 8192
            || options.height > 8192
            || u64::from(options.width) * u64::from(options.height) > 8_388_608
        {
            return Err(format!(
                "Float frame exceeds 8192 per side / 8 million pixels (got {}x{})",
                options.width, options.height
            ));
        }
        let density = if options.raster_profile.is_export() {
            2
        } else {
            1
        };
        let mut pixels = vec![Pixel::default(); options.width as usize * options.height as usize];
        let mut stats = Stats::default();
        let tile_side = 512 / density;
        let mut plan = (!self.display_degrade
            && (options.width > tile_side || options.height > tile_side))
            .then(CpuFramePlan::new);
        for y in (0..options.height).step_by(tile_side as usize) {
            for x in (0..options.width).step_by(tile_side as usize) {
                let w = (options.width - x).min(tile_side);
                let h = (options.height - y).min(tile_side);
                if x + w == options.width
                    && y + h == options.height
                    && let Some(frame) = &mut plan
                {
                    frame.last_tile();
                }
                let rect = self.linear_rect_pixels_planned(options, x, y, w, h, plan.as_mut())?;
                stats.accumulate(&self.stats);
                for (row, chunk) in rect.chunks(w as usize).enumerate() {
                    let start = (y as usize + row) * options.width as usize + x as usize;
                    pixels[start..start + w as usize].copy_from_slice(chunk);
                }
            }
        }
        self.stats = stats;

        Ok(pixels)
    }

    /// The linear f32 pixels of one device-pixel rectangle — the shared
    /// per-rect body of [`Self::render_linear`] and, encoded through the
    /// document settings, of [`Self::render_device_rect`] on managed
    /// documents, so tile bytes and full-frame bytes derive from the same
    /// math by construction.
    fn linear_rect_pixels(
        &mut self,
        options: &RenderOptions,
        x: u32,
        y: u32,
        w: u32,
        h: u32,
    ) -> Result<Vec<Pixel>, String> {
        self.linear_rect_pixels_planned(options, x, y, w, h, None)
    }
    fn linear_rect_pixels_planned(
        &mut self,
        options: &RenderOptions,
        x: u32,
        y: u32,
        w: u32,
        h: u32,
        mut plan: Option<&mut CpuFramePlan>,
    ) -> Result<Vec<Pixel>, String> {
        let density = if options.raster_profile.is_export() {
            2
        } else {
            1
        };
        let tile = Rect::new(x as i32, y as i32, w, h);
        // The original first padding query precedes layout resolution. Never
        // use that provisional document to populate the frame's backdrop list.
        let extra = match plan.as_deref_mut() {
            Some(frame) if !self.layout_dirty => frame.padding(self, options, tile, density)?,
            _ => crate::export::backdrop_padding(self, options, tile)?,
        };
        let source = if density == 2 {
            crate::fidelity::source(options, 0, 0, w, h)?
        } else {
            let mut source = options.clone();
            source.width = w;
            source.height = h;
            source
        };
        let viewport = Rect::new(
            (x * density) as i32,
            (y * density) as i32,
            w * density,
            h * density,
        );
        let coherent = crate::fidelity::coherent_samples(
            self.doc
                .as_ref()
                .unwrap_or_else(|| panic!("document loaded")),
            options,
        );
        let surfaces = self.render_surfaces_budget_plan(
            &source,
            coherent,
            viewport,
            ExportPadding::Extra(extra * density as i32),
            Budget::new(COMPOSITING_BYTES),
            plan,
            false,
        )?;
        let mut pixels = Vec::with_capacity((w * h) as usize);
        // The divisor is invariant per rectangle; dividing by one is the
        // identity, so the common single-surface frame skips the division.
        let divisor = (surfaces.len() as u32 * density * density) as f32;
        let identity = divisor == 1.;
        for ty in y..y + h {
            for tx in x..x + w {
                let sx = (tx * density) as i32;
                let sy = (ty * density) as i32;
                let mut value = [0.; 4];
                for surface in &surfaces {
                    for yy in 0..density as i32 {
                        for xx in 0..density as i32 {
                            let p = surface.at(sx + xx, sy + yy);
                            if identity {
                                for (c, value) in value.iter_mut().enumerate() {
                                    *value += p.0[c];
                                }
                            } else {
                                for (c, value) in value.iter_mut().enumerate() {
                                    *value += p.0[c] / divisor;
                                }
                            }
                        }
                    }
                }
                let p = Pixel(value);
                if p.0.iter().any(|v| !v.is_finite() || v.abs() > 65504.) {
                    return Err("Rendered color exceeds finite float16 range".into());
                }
                pixels.push(p);
            }
        }
        Ok(pixels)
    }

    pub fn render_png(&mut self, options: &RenderOptions) -> Result<Vec<u8>, String> {
        self.prepare_frame(options)?;
        crate::export::render_png(self, options)
    }
    /// Render one device-pixel rectangle of the current page — the CPU
    /// counterpart of the GPU cropped compile. Dirty-region renderers use it
    /// to repaint only affected tiles; the bytes equal the same rectangle of
    /// a full [`Self::render`] because full renders are themselves stitched
    /// from these tiles.
    pub fn render_device_rect(
        &mut self,
        options: &RenderOptions,
        x: u32,
        y: u32,
        w: u32,
        h: u32,
    ) -> Result<Vec<u8>, String> {
        match self.render_device_rect_once(options, x, y, w, h) {
            Ok(bytes) => Ok(bytes),
            // Only an explicitly interactive byte preview may drop an oversized
            // effect. The tiled exact cache calls the strict implementation below.
            Err(error)
                if options.interactive_effects
                    && display_pressure(&error)
                    && !self.display_degrade =>
            {
                self.display_degrade = true;
                let degraded = self.render_device_rect_once(options, x, y, w, h);
                self.display_degrade = false;
                self.clear_degrade_prep();
                degraded.map_err(|_| error)
            }
            Err(error) => Err(error),
        }
    }
    fn render_device_rect_once(
        &mut self,
        options: &RenderOptions,
        x: u32,
        y: u32,
        w: u32,
        h: u32,
    ) -> Result<Vec<u8>, String> {
        self.prepare_frame(options)?;
        self.resolve_layout_for_page(&options.page_id)?;
        if options.pixel_preview.is_some() {
            return Err("Pixel preview presents a resampled frame".into());
        }
        if x >= options.width || y >= options.height {
            return Err("Tile origin outside viewport".into());
        }
        let w = w.min(options.width - x);
        let h = h.min(options.height - y);
        if w == 0 || h == 0 {
            return Ok(Vec::new());
        }
        // Managed documents render through the linear pipeline and encode
        // with the document settings — the same pixels [`Self::render`]
        // produces, so tile residency and full frames stay byte-identical.
        if let Some(settings) = self.color_settings() {
            let pixels = self.linear_rect_pixels(options, x, y, w, h)?;
            let transform = settings.prepare_output(Default::default());
            return Ok(pixels
                .into_iter()
                .flat_map(|p| {
                    transform
                        .apply(p)
                        .map(|v| (v.clamp(0., 1.) * 255.).round_ties_even() as u8)
                })
                .collect());
        }
        let coherent = self
            .doc
            .as_ref()
            .is_some_and(|doc| crate::fidelity::coherent_samples(doc, options));
        if options.raster_profile == crate::fidelity::RasterProfile::Analytic {
            let tile = Rect::new(x as i32, y as i32, w, h);
            // A page with no backdrop reader cannot emit any padding term.
            // The cached page proof replaces the two structural walks that
            // `tile_backdrop_padding` otherwise runs for every device rect.
            let padding = if self.page_has_backdrop_effects(&options.page_id)? {
                crate::export::tile_backdrop_padding(self, options, tile)?
            } else {
                0
            };
            let mut cropped = options.clone();
            cropped.width = w;
            cropped.height = h;
            let reuse = self.pose_prefix.is_some() && options.animation.is_none();
            let mut result = self.render_surfaces_budget_plan(
                &cropped,
                coherent,
                tile,
                ExportPadding::Extra(padding),
                Budget::new(COMPOSITING_BYTES),
                None,
                reuse,
            );
            if reuse && result.as_ref().is_err_and(|error| display_pressure(error)) {
                self.pose_prefix = None;
                result = self.render_surfaces_budget_plan(
                    &cropped,
                    coherent,
                    tile,
                    ExportPadding::Extra(padding),
                    Budget::new(COMPOSITING_BYTES),
                    None,
                    false,
                );
            }
            let planes: Vec<_> = result?.iter().map(|surface| surface.rgba8(tile)).collect();
            if coherent {
                Ok(crate::fidelity::resolve_sample_planes([
                    &planes[0], &planes[1], &planes[2], &planes[3],
                ]))
            } else {
                Ok(planes.into_iter().next().expect("one render plane"))
            }
        } else {
            self.export_tile(options, coherent, x, y, w, h)
        }
    }
    pub fn render_color_png(
        &mut self,
        options: &RenderOptions,
        output: crate::color::ColorOutput,
    ) -> Result<Vec<u8>, String> {
        self.render_color_png_with_density(options, output, None)
    }
    pub(crate) fn render_color_png_with_density(
        &mut self,
        options: &RenderOptions,
        output: crate::color::ColorOutput,
        pixel_dims: Option<png::PixelDimensions>,
    ) -> Result<Vec<u8>, String> {
        let settings = self
            .doc
            .as_ref()
            .and_then(|d| d.color_management)
            .ok_or("Color export requires a managed document")?;
        // Restrict native P3 stencil integration to PNG. Float display
        // references and GPU scenes retain their existing phase contract.
        let previous = self.rendering_png_region;
        self.rendering_png_region |= settings.uses_encoded_p3();
        let pixels = self.render_linear(options);
        self.rendering_png_region = previous;
        let pixels = pixels?;
        crate::export::encode_color_png_with_density(
            options.width,
            options.height,
            &pixels,
            settings,
            output,
            pixel_dims,
        )
    }
    pub(crate) fn export_tile(
        &mut self,
        options: &RenderOptions,
        coherent: bool,
        x: u32,
        y: u32,
        w: u32,
        h: u32,
    ) -> Result<Vec<u8>, String> {
        let tile = Rect::new(x as i32, y as i32, w, h);
        let result = crate::export::backdrop_padding(self, options, tile).and_then(|padding| {
            self.export_tile_with_padding(options, coherent, tile, ExportPadding::Extra(padding))
        });
        if options.raster_profile.is_device_export()
            && options.animation.is_none()
            && !self.rendering_png_region
            && result.as_ref().is_err_and(|error| {
                matches!(
                    error.as_str(),
                    crate::export::BACKDROP_PADDING_BUDGET_ERROR
                        | "Compositing memory budget exceeded"
                )
            })
        {
            return self.render_sketch_viewport_tile(options, coherent, tile);
        }
        result
    }

    fn render_sketch_viewport_tile(
        &mut self,
        options: &RenderOptions,
        coherent: bool,
        tile: Rect,
    ) -> Result<Vec<u8>, String> {
        let viewport = Rect::new(tile.x * 2, tile.y * 2, tile.w * 2, tile.h * 2);
        let required = crate::export::sketch_viewport_backdrop_extent(self, options, viewport)?;
        let result = self.export_tile_with_padding(
            options,
            coherent,
            tile,
            ExportPadding::Required(required),
        );
        // Keep the same camera, absolute sampling lattice and complete lens
        // captures while reducing the output extent held by one allocation.
        // Stop if even a small tile's actual dependency cannot fit.
        if tile.w.max(tile.h) <= 64
            || !result
                .as_ref()
                .is_err_and(|error| error == "Compositing memory budget exceeded")
        {
            return result;
        }
        let (first, second) = if tile.w >= tile.h {
            let left = tile.w / 2;
            (
                Rect::new(tile.x, tile.y, left, tile.h),
                Rect::new(tile.x + left as i32, tile.y, tile.w - left, tile.h),
            )
        } else {
            let top = tile.h / 2;
            (
                Rect::new(tile.x, tile.y, tile.w, top),
                Rect::new(tile.x, tile.y + top as i32, tile.w, tile.h - top),
            )
        };
        let mut pixels = vec![0; tile.pixels() * 4];
        let mut stats = Stats::default();
        for part in [first, second] {
            crate::render_cancellation::checkpoint()?;
            let rendered = self.render_sketch_viewport_tile(options, coherent, part)?;
            stats.accumulate(&self.stats);
            let width = part.w as usize * 4;
            for (row, bytes) in rendered.chunks_exact(width).enumerate() {
                let offset = ((part.y - tile.y) as usize + row) * tile.w as usize * 4
                    + (part.x - tile.x) as usize * 4;
                pixels[offset..offset + width].copy_from_slice(bytes);
            }
        }
        self.stats = stats;
        Ok(pixels)
    }
    pub(crate) fn export_tile_with_padding(
        &mut self,
        options: &RenderOptions,
        coherent: bool,
        tile: Rect,
        padding: ExportPadding,
    ) -> Result<Vec<u8>, String> {
        let Rect { x, y, w, h } = tile;
        if options.raster_profile.is_export() {
            let source = self.export_source(options, w, h)?;
            let viewport = Rect::new(x * 2, y * 2, w * 2, h * 2);
            let mut planes = match padding {
                ExportPadding::Extra(halo) => {
                    self.render_scene_inner_at(&source, coherent, viewport, halo * 2)?
                }
                ExportPadding::Required(_) => self
                    .render_surfaces_budget_plan(
                        &source,
                        coherent,
                        viewport,
                        padding,
                        Budget::new(COMPOSITING_BYTES),
                        None,
                        false,
                    )?
                    .iter()
                    .map(|surface| surface.rgba8(viewport))
                    .collect(),
            };
            if coherent {
                let samples = [
                    &planes[0][..],
                    &planes[1][..],
                    &planes[2][..],
                    &planes[3][..],
                ];
                let mut bytes = if source.raster_profile.is_software() {
                    crate::fidelity::resolve_software_sample_planes_2x(
                        samples,
                        w,
                        h,
                        self.allows_software_color_coverage(options),
                    )
                } else {
                    crate::fidelity::resolve_sample_planes_2x(samples, w, h)
                };
                if source.raster_profile.is_device_export() {
                    crate::fidelity::apply_false_half_fixes(
                        &mut bytes,
                        [&planes[0], &planes[1], &planes[2], &planes[3]],
                        w,
                        h,
                        viewport.x,
                        viewport.y,
                        &self.false_half_fixes,
                    );
                }
                self.false_half_fixes.clear();
                Ok(bytes)
            } else {
                let source = planes.remove(0);
                Ok(crate::fidelity::downsample(&source, w, h))
            }
        } else {
            let mut cropped = options.clone();
            cropped.width = w;
            cropped.height = h;
            let planes: Vec<_> = self
                .render_surfaces_budget_plan(
                    &cropped,
                    coherent,
                    tile,
                    padding,
                    Budget::new(COMPOSITING_BYTES),
                    None,
                    false,
                )?
                .iter()
                .map(|surface| surface.rgba8(tile))
                .collect();
            if coherent {
                Ok(crate::fidelity::resolve_sample_planes([
                    &planes[0], &planes[1], &planes[2], &planes[3],
                ]))
            } else {
                Ok(planes.into_iter().next().expect("one render plane"))
            }
        }
    }
    pub(crate) fn export_tile_rgba16_with_padding(
        &mut self,
        options: &RenderOptions,
        coherent: bool,
        tile: Rect,
        padding: ExportPadding,
        space: crate::color::ColorSpace,
    ) -> Result<Vec<u8>, String> {
        let Rect { x, y, w, h } = tile;
        let density = if options.raster_profile.is_export() {
            2u32
        } else {
            1u32
        };
        let (source, viewport, scaled_padding) = if density == 2 {
            let source = self.export_source(options, w, h)?;
            let viewport = Rect::new(x * 2, y * 2, w * 2, h * 2);
            let scaled_padding = match padding {
                ExportPadding::Extra(halo) => ExportPadding::Extra(halo * 2),
                ExportPadding::Required(rect) => ExportPadding::Required(rect),
            };
            (source, viewport, scaled_padding)
        } else {
            let mut cropped = options.clone();
            cropped.width = w;
            cropped.height = h;
            (cropped, tile, padding)
        };
        let surfaces = self.render_surfaces_budget_plan(
            &source,
            coherent,
            viewport,
            scaled_padding,
            Budget::new(COMPOSITING_BYTES),
            None,
            false,
        )?;
        let divisor = f64::from(surfaces.len() as u32 * density * density);
        let mut out = Vec::with_capacity(w as usize * h as usize * 8);
        for ty in y..y + h as i32 {
            for tx in x..x + w as i32 {
                let sx = tx * density as i32;
                let sy = ty * density as i32;
                let mut sum = [0.0_f64; 4];
                for surface in &surfaces {
                    for yy in 0..density as i32 {
                        for xx in 0..density as i32 {
                            let p = surface.at(sx + xx, sy + yy);
                            for c in 0..4 {
                                sum[c] += f64::from(p.0[c]);
                            }
                        }
                    }
                }
                let a = (sum[3] / divisor).clamp(0., 1.);
                let mut rgb = if a > 0. {
                    [
                        (sum[0] / divisor / a).clamp(0., 1.),
                        (sum[1] / divisor / a).clamp(0., 1.),
                        (sum[2] / divisor / a).clamp(0., 1.),
                    ]
                } else {
                    [0., 0., 0.]
                };
                if space == crate::color::ColorSpace::DisplayP3 {
                    rgb = crate::color::encoded_srgb_to_display_p3(rgb);
                }
                for channel in [rgb[0], rgb[1], rgb[2], a] {
                    let code = (channel.clamp(0., 1.) * 65535.).round_ties_even() as u16;
                    out.extend_from_slice(&code.to_be_bytes());
                }
            }
        }
        Ok(out)
    }
}
struct AccountedMask {
    mask: Mask,
    _allocation: Allocation,
}
struct AccountedSamples {
    masks: SampleMasks,
    _allocation: Allocation,
}
impl std::ops::Deref for AccountedSamples {
    type Target = SampleMasks;
    fn deref(&self) -> &SampleMasks {
        &self.masks
    }
}
impl Coverage for AccountedMask {
    fn rect(&self) -> Rect {
        self.mask.rect
    }
    fn at(&self, x: i32, y: i32) -> f32 {
        self.mask.at(x, y)
    }
}

/// Axis-aligned bounds of mask samples that can change a composited pixel.
/// Coverage of zero multiplies the backdrop to zero, so glass shading outside
/// this box does not affect the layer.
fn nonzero_coverage_bounds(mask: &impl Coverage) -> Option<Rect> {
    let rect = mask.rect();
    let mut min_x = rect.right();
    let mut min_y = rect.bottom();
    let mut max_x = rect.x - 1;
    let mut max_y = rect.y - 1;
    for y in rect.y..rect.bottom() {
        for x in rect.x..rect.right() {
            if mask.at(x, y) > 0. {
                min_x = min_x.min(x);
                min_y = min_y.min(y);
                max_x = max_x.max(x);
                max_y = max_y.max(y);
            }
        }
    }
    if max_x < min_x || max_y < min_y {
        return None;
    }
    Some(Rect::new(
        min_x,
        min_y,
        (max_x - min_x + 1) as u32,
        (max_y - min_y + 1) as u32,
    ))
}
impl Engine {
    /// Content revision of the loaded scene: bumped on every document
    /// install (load, patch, animation sample) and font change. This is the
    /// identity a [`crate::render_instruction::RenderInstruction`] compares
    /// to decide whether tiles must re-rasterise.
    pub fn content_revision(&self) -> u64 {
        self.geo_revision
    }

    /// Identity of a compiled scene that render options do not carry: content
    /// revision, glyph-origin quantisation, and image-mip selection.
    ///
    /// `None` while layout is dirty or the document is animated. Callers must
    /// not retain a frame for a missing lineage: the next compile can change
    /// pixels without a further revision bump.
    pub fn gpu_scene_lineage(&self) -> Option<(u64, bool, bool)> {
        self.static_scene_revision()
    }

    /// Read/write access to the Sketch-parity tiled renderer owned by this
    /// engine. Created on first use with default (sequential) flags.
    /// `render_tiled_frame` and `update_tiled_frame` enable native parallelism
    /// when those flags are still the default.
    pub fn tiled_renderer_mut(&mut self) -> &mut crate::tiled_renderer::TiledRenderer {
        self.tiled
            .get_or_insert_with(crate::tiled_renderer::TiledRenderer::default)
    }

    pub fn tiled_renderer(&self) -> Option<&crate::tiled_renderer::TiledRenderer> {
        self.tiled.as_ref()
    }

    /// The render instruction for one frame under `options` — the identity
    /// the tiled renderer compares against what it already rendered. The
    /// viewport is the world rectangle the device viewport shows
    /// (`device = world * zoom + view.xy`, the camera matrix below).
    pub fn render_instruction_for(
        &self,
        options: &RenderOptions,
    ) -> Result<crate::render_instruction::RenderInstruction, String> {
        use crate::render_instruction::{ColorSpaceId, InstructionOptions};
        let zoom = options.view.zoom;
        if !zoom.is_finite() || zoom <= 0. {
            return Err("Invalid camera zoom for a render instruction".into());
        }
        Ok(crate::render_instruction::RenderInstruction {
            page_id: options.page_id.clone(),
            viewport: [
                -options.view.x / zoom,
                -options.view.y / zoom,
                f64::from(options.width) / zoom,
                f64::from(options.height) / zoom,
            ],
            zoom,
            level_scale: crate::tile_stack::exact_bucket_scale(zoom),
            backing_scale: 1.,
            content_revision: self.geo_revision,
            options: InstructionOptions::new(
                options.transparent,
                options.grid,
                options.raster_profile.tag(),
            )
            .with_interactive_effects(options.interactive_effects)
            .with_checkerboard(options.checkerboard)
            .with_animation(options.animation.as_ref()),
            color_space: ColorSpaceId::of(&self.color_settings()),
        })
    }

    pub fn update_tiled_frame(
        &mut self,
        options: &RenderOptions,
        damage: Option<&[crate::render_instruction::WorldRect]>,
    ) -> Result<crate::tiled_renderer::TiledFrame, String> {
        let instruction = self.render_instruction_for(options)?;
        if options.pixel_preview.is_some() {
            return Err("Pixel preview presents a resampled frame".into());
        }
        // The renderer drives this engine as its raster source, so it must
        // step outside the struct for the duration of the update.
        let mut renderer = std::mem::take(
            self.tiled
                .get_or_insert_with(crate::tiled_renderer::TiledRenderer::default),
        );
        renderer.enable_native_parallelism();
        // The payload path uploads whole tile textures, so any partial band
        // tile a display frame left unfinished is completed here.
        renderer.set_viewport_band_paint(false);
        let status = renderer.update_with_instruction(self, options, &instruction, damage);
        let previous_level = renderer.previous_level();
        let telemetry = renderer.telemetry().report_statistics();
        self.tiled = Some(renderer);
        // Both hosts (wasm assembly and the native tiled host) rebuild the
        // full canvas per frame, so the payload is the visible resident set —
        // not Sketch's incremental redraw set, which would drop tiles that
        // stayed resident through a pan.
        let mut frame = self.tiled_frame_payload(options, &instruction, status?);
        frame.previous_level = previous_level;
        frame.telemetry = telemetry;
        Ok(frame)
    }

    /// After `update_tiled_frame`, every resident tile of the composited
    /// level (dirty or not) — the upload set for a canvas rebuild after
    /// resize or device loss.
    pub fn tiled_visible_tiles(
        &mut self,
        options: &RenderOptions,
    ) -> Result<crate::tiled_renderer::TiledFrame, String> {
        let instruction = self.render_instruction_for(options)?;
        // Ensure the level exists even before any update ran.
        self.tiled_renderer_mut()
            .tile_level_with_scale(instruction.level_scale)?;
        Ok(self.tiled_frame_payload(
            options,
            &instruction,
            crate::tiled_renderer::UpdateStatus::Completed,
        ))
    }

    fn tiled_frame_payload(
        &mut self,
        options: &RenderOptions,
        instruction: &crate::render_instruction::RenderInstruction,
        status: crate::tiled_renderer::UpdateStatus,
    ) -> crate::tiled_renderer::TiledFrame {
        let scale = instruction.level_scale;
        let level_index = crate::tiled_renderer::level_index_for_scale(scale);
        let mut tiles = Vec::new();
        let mut bytes = Vec::new();
        if let Some(level) = self.tiled_renderer().and_then(|r| r.level(level_index)) {
            // Visible residency only: hosts assemble the current viewport, so
            // offscreen history tiles must not ride along (they would blit at
            // their fixed world position forever — the ghost-trail bug).
            let selected: Vec<[i32; 2]> = level
                .addresses_for_world(instruction.viewport)
                .unwrap_or_default();
            tiles.reserve(selected.len());
            for address in selected {
                let Some(entry) = level.tile(&address) else {
                    continue;
                };
                if !level.tile_is_complete(&address) {
                    continue;
                }
                tiles.push(crate::tiled_renderer::TiledTile {
                    level: level_index,
                    address,
                    world: level.tile_world_rect(address),
                    content_revision: entry.content_revision,
                    byte_offset: bytes.len(),
                    byte_len: entry.surface.bytes().len(),
                });
                bytes.extend_from_slice(entry.surface.bytes());
            }
        }
        let renderer = self.tiled_renderer().expect("payload after update");
        crate::tiled_renderer::TiledFrame {
            status,
            level: level_index,
            previous_level: renderer.previous_level(),
            level_scale: scale,
            zoom: options.view.zoom,
            telemetry: renderer.telemetry().report_statistics(),
            tiles,
            bytes,
        }
    }

    /// One settled device frame. Aligned cameras reuse tiled residency when
    /// world tiles can supply the exact viewport. Analytic backdrop reads
    /// can depend on the viewport boundary and use viewport residency.
    pub fn render_tiled_frame(
        &mut self,
        options: &RenderOptions,
        damage: Option<&[crate::render_instruction::WorldRect]>,
    ) -> Result<crate::tiled_renderer::AssembledFrame, String> {
        self.assemble_tiled_frame(options, damage, TiledAssembly::Exact)
    }

    /// An explicitly approximate preview may resample or shift bucket pixels.
    /// Keep its reusable residency available when settling at another camera.
    pub fn render_tiled_preview_frame(
        &mut self,
        options: &RenderOptions,
        damage: Option<&[crate::render_instruction::WorldRect]>,
    ) -> Result<crate::tiled_renderer::AssembledFrame, String> {
        self.assemble_tiled_frame(options, damage, TiledAssembly::Preview)
    }

    fn assemble_tiled_frame(
        &mut self,
        options: &RenderOptions,
        damage: Option<&[crate::render_instruction::WorldRect]>,
        assembly: TiledAssembly,
    ) -> Result<crate::tiled_renderer::AssembledFrame, String> {
        Ok(self
            .assemble_tiled_frame_parts(options, damage, assembly)?
            .0)
    }

    /// Assembly pass plus the number of visible addresses the owning level
    /// requested (`None` when the level was unavailable), which the caller
    /// uses to reject incomplete residency.
    fn assemble_tiled_frame_parts(
        &mut self,
        options: &RenderOptions,
        damage: Option<&[crate::render_instruction::WorldRect]>,
        assembly: TiledAssembly,
    ) -> Result<(crate::tiled_renderer::AssembledFrame, Option<usize>), String> {
        use crate::tiled_renderer::{AssembledFrame, UpdateStatus, level_index_for_scale};
        // Core update only — no payload byte concatenation, the composition
        // reads residency surfaces directly.
        let instruction = self.render_instruction_for(options)?;
        if options.pixel_preview.is_some() {
            return Err("Pixel preview presents a resampled frame".into());
        }
        let level_index = level_index_for_scale(instruction.level_scale);
        let off_bucket = options.view.zoom != instruction.level_scale;
        let fractional_phase = options.view.x.fract() != 0. || options.view.y.fract() != 0.;
        let backdrop_viewport = assembly == TiledAssembly::Exact
            && self.analytic_backdrop_requires_viewport(options)?;
        self.warm_tile_worker_proofs(&options.page_id);
        // Only two consecutive misses of the same off-bucket analytic camera
        // may copy a frame into the shared exact viewport cache. Continuous
        // zoom or pan changes the key on every request, so it stays on the
        // render-only path.
        let off_bucket_exact = assembly == TiledAssembly::Exact
            && damage.is_none()
            && off_bucket
            && self.off_bucket_analytic_exact_display(options);
        if !off_bucket_exact {
            self.settled_off_bucket_exact = None;
        }
        // A checkerboard is a screen-anchored backdrop whose 16px phase is
        // defined in viewport device coordinates. Tiles are world-anchored and
        // reused across pans, so their local target-rect coordinates cannot
        // carry that phase: assembling them inverts the cells on a 16px pan
        // (#3531). Every other exact display entry already rejects the
        // checkerboard from residency; keep `render_tiled_frame` consistent
        // by rendering a full certified viewport instead.
        if assembly != TiledAssembly::Preview
            && (backdrop_viewport || off_bucket || fractional_phase || options.checkerboard)
        {
            // The returned pixels stay on the requested lattice. Paint that
            // frame before the bucket update so tile workers cannot change
            // the samples this camera certifies. An off-bucket zoom used to
            // stop after the exact frame, so the new mip never received tiles
            // and the previous level was not recorded.
            let mut exact_viewport_reused = false;
            let rgba = if damage.is_some() {
                // An edit can change bytes inside the overlap. Do not shift a
                // frame whose retained pixels predate that damage.
                crate::render_cancellation::checkpoint()?;
                let bytes = self.render_unretained(options)?;
                crate::render_cancellation::checkpoint()?;
                self.exact_viewports
                    .retain(|frame| frame.key.page != options.page_id);
                self.pan_tiles
                    .retain(|tile| tile.key.page != options.page_id);
                bytes
            } else if self.analytic_exact_display(options) {
                // Backdrop and fractional cameras stay on the certified
                // viewport. An integer device pan reuses the overlap and
                // repaints the exposed band, including backdrop support.
                crate::render_cancellation::checkpoint()?;
                if let Some(bytes) = self
                    .recall_exact_viewport(options)
                    .or_else(|| self.recall_pan_tile(options).map(|(bytes, _)| bytes))
                {
                    crate::render_cancellation::checkpoint()?;
                    self.stats = Stats::default();
                    exact_viewport_reused = true;
                    bytes
                } else if let Ok(Some(bytes)) = self.shift_exact_pan(options) {
                    crate::render_cancellation::checkpoint()?;
                    self.store_exact_viewport(options, &bytes, backdrop_viewport)?;
                    bytes
                } else {
                    let bytes = self.render_unretained(options)?;
                    crate::render_cancellation::checkpoint()?;
                    self.remember_exact_viewport(options, &bytes)?;
                    bytes
                }
            } else if off_bucket_exact {
                // Settled off-bucket cameras share the same certified
                // viewport bytes, but only after this camera has missed
                // twice in a row. The first miss renders without caching.
                crate::render_cancellation::checkpoint()?;
                if let Some(bytes) = self
                    .recall_exact_viewport(options)
                    .or_else(|| self.recall_pan_tile(options).map(|(bytes, _)| bytes))
                {
                    crate::render_cancellation::checkpoint()?;
                    self.stats = Stats::default();
                    self.settled_off_bucket_exact = None;
                    exact_viewport_reused = true;
                    bytes
                } else {
                    let candidate =
                        ExactViewportKey::from_options(self.content_revision(), options);
                    let repeated = candidate.as_ref().is_some_and(|key| {
                        self.settled_off_bucket_exact.as_ref() == Some(key)
                    });
                    if repeated {
                        // The second consecutive miss is the only admission
                        // point that copies this camera's whole frame.
                        self.settled_off_bucket_exact = None;
                        if let Ok(Some(bytes)) = self.shift_exact_pan(options) {
                            crate::render_cancellation::checkpoint()?;
                            self.store_exact_viewport(options, &bytes, backdrop_viewport)?;
                            bytes
                        } else {
                            let bytes = self.render_unretained(options)?;
                            crate::render_cancellation::checkpoint()?;
                            self.remember_exact_viewport(options, &bytes)?;
                            bytes
                        }
                    } else {
                        let bytes = self.render_unretained(options)?;
                        crate::render_cancellation::checkpoint()?;
                        self.settled_off_bucket_exact = candidate;
                        bytes
                    }
                }
            } else {
                self.render_unretained(options)?
            };
            let (status, previous_level, telemetry) = if off_bucket && !backdrop_viewport {
                let (bucket_status, previous_level, telemetry) =
                    self.publish_settled_bucket(options, &instruction, damage)?;
                // NoChange from the mip bucket used to hide a re-rasterised
                // exact viewport. Only report it when the viewport was reused.
                let status = if exact_viewport_reused {
                    bucket_status
                } else {
                    UpdateStatus::Completed
                };
                (status, previous_level, telemetry)
            } else {
                let renderer = self.tiled_renderer();
                (
                    if exact_viewport_reused {
                        UpdateStatus::NoChange
                    } else {
                        UpdateStatus::Completed
                    },
                    renderer.and_then(|renderer| renderer.previous_level()),
                    renderer
                        .map(|renderer| renderer.telemetry().report_statistics())
                        .unwrap_or_default(),
                )
            };
            return Ok((
                AssembledFrame {
                    status,
                    level: level_index,
                    previous_level,
                    level_scale: instruction.level_scale,
                    telemetry,
                    visible_tiles: 0,
                    exact_viewport: true,
                    exact_viewport_reused,
                    rgba,
                },
                None,
            ));
        }
        let mut renderer = std::mem::take(
            self.tiled
                .get_or_insert_with(crate::tiled_renderer::TiledRenderer::default),
        );
        renderer.enable_native_parallelism();
        renderer.set_viewport_band_paint(true);
        let status = renderer.update_with_instruction(self, options, &instruction, damage);
        let previous_level = renderer.previous_level();
        let telemetry = renderer.telemetry().report_statistics();
        self.tiled = Some(renderer);
        let status = status?;
        let mut pairs: Vec<([f64; 4], &[u8])> = Vec::new();
        let mut visible_addresses = None;
        if let Some(level) = self.tiled_renderer().and_then(|r| r.level(level_index)) {
            let addresses = level.addresses_for_world(instruction.viewport)?;
            visible_addresses = Some(addresses.len());
            for address in addresses {
                if let Some(entry) = level.tile(&address) {
                    pairs.push((level.tile_world_rect(address), entry.surface.bytes()));
                }
            }
        }
        let visible_tiles = pairs.len();
        let rgba = crate::tiled_renderer::assemble_tiles(
            pairs.into_iter(),
            instruction.level_scale,
            options,
        );
        Ok((
            AssembledFrame {
                status,
                level: level_index,
                previous_level,
                level_scale: instruction.level_scale,
                telemetry,
                visible_tiles,
                exact_viewport: false,
                exact_viewport_reused: false,
                rgba,
            },
            visible_addresses,
        ))
    }

    /// Raster the bucket that owns this settled camera without presenting
    /// those tiles as the device frame. The caller still returns an exact
    /// viewport. A repeat of the same instruction does not rasterise again,
    /// and other mip levels stay resident.
    fn publish_settled_bucket(
        &mut self,
        options: &RenderOptions,
        instruction: &crate::render_instruction::RenderInstruction,
        damage: Option<&[crate::render_instruction::WorldRect]>,
    ) -> Result<
        (
            crate::tiled_renderer::UpdateStatus,
            Option<usize>,
            crate::render_telemetry::TelemetryReport,
        ),
        String,
    > {
        let mut renderer = std::mem::take(
            self.tiled
                .get_or_insert_with(crate::tiled_renderer::TiledRenderer::default),
        );
        renderer.enable_native_parallelism();
        renderer.set_viewport_band_paint(true);
        let status = renderer.update_with_instruction(self, options, instruction, damage);
        let previous_level = renderer.previous_level();
        let telemetry = renderer.telemetry().report_statistics();
        self.tiled = Some(renderer);
        Ok((status?, previous_level, telemetry))
    }

    /// Workers are fresh snapshots per tile batch. Warm the camera-independent
    /// revision proofs so snapshots share them instead of re-walking the page
    /// for every tile.
    fn warm_tile_worker_proofs(&mut self, page_id: &str) {
        let _ = self.scene_features();
        let _ = self.plain_roots_for(page_id);
    }

    /// An isolated engine sharing fonts, decoded images and flattened path
    /// caches through Arc clones — the worker context Sketch's
    /// `_doParallelRasterisationOfScene` draws through (one CGContext per
    /// worker over the same immutable scene). Camera prepare caches are not
    /// shared: each worker computes its own for the tile camera it serves.
    pub(crate) fn snapshot_worker(&self) -> Engine {
        Engine {
            source_doc: self.source_doc.clone(),
            source_doc_bytes: self.source_doc_bytes,
            retained_source_size: self.retained_source_size.clone(),
            text_base: self.text_base.clone(),
            animation_base: self.animation_base.clone(),
            animation_sample: self.animation_sample.clone(),
            layout_dirty: self.layout_dirty,
            layout_resolved_pages: self.layout_resolved_pages.clone(),
            layout_noop_verified: self.layout_noop_verified,
            doc: self.doc.clone(),
            fonts: self.fonts.clone(),
            images: self.images.clone(),
            rendering_png_region: self.rendering_png_region,
            png_frame: self.png_frame,
            paths: self.paths.clone(),
            local_strokes: self.local_strokes.clone(),
            stats: Stats::default(),
            scene_peak_bytes: 0,
            budget_rejections: 0,
            last_rejection: None,
            display_degrade: false,
            display_budget_cache: None,
            degrade_epoch: 0,
            degrade_frame: None,
            degrade_prepared: None,
            // Workers share the owner's ledger handle so GPU accounting is
            // not split across engine clones (clone = same Arc state).
            gpu_memory: self.gpu_memory.clone(),
            linear_tiles: std::collections::HashMap::new(),
            linear_tiles_order: Vec::new(),
            linear_tiles_options: None,
            geo_revision: self.geo_revision,
            interaction_transform_revision: None,
            camera_prepare: None,
            cpu_geometry: crate::pose_geometry::PoseGeometryCache::default(),
            pending_cpu_geometry: None,
            line_basis: crate::pose_geometry::LineBasisCache::default(),
            world_support: None,
            source_compile_context: None,
            pending_camera: None,
            pending_layout: self.pending_layout.clone(),
            camera_residency: crate::gpu::CameraResidency::default(),
            frame_scene: crate::gpu::FrameSceneContext::default(),
            page_support: None,
            render_index: self.render_index.clone(),
            tiled: None,
            exact_viewports: Vec::new(),
            pan_tiles: Vec::new(),
            settled_off_bucket_exact: None,
            image_planes: crate::image_plane::ImagePlaneCache::default(),
            analytic_backdrop_page: self.analytic_backdrop_page.clone(),
            scene_features: self.scene_features,
            plain_root_cache: self.plain_root_cache.clone(),
            pose_prefix: self.pose_prefix.clone(),
            settled_cuts: Arc::clone(&self.settled_cuts),
            false_half_fixes: Vec::new(),
        }
    }

    /// Static interaction lanes may share immutable font/image/path resources
    /// and COW-shared prepared geometry/world support after the host proves the
    /// complete source document is identical.
    pub(crate) fn snapshot_static_worker(&self) -> Option<Engine> {
        let source = self.source_doc.as_ref()?;
        if !source.animations.is_empty() || self.animation_sample.is_some() {
            return None;
        }
        let mut forked = self.snapshot_worker();
        forked.camera_prepare = self
            .camera_prepare
            .as_ref()
            .map(crate::gpu::CameraPrepare::fork_without_programs);
        forked.world_support = self.world_support.clone();
        forked.page_support = self.page_support.clone();
        Some(forked)
    }
    /// Render-only root scope over the same authoritative document. The
    /// existing COW snapshot and patch admission keep component dependencies
    /// reachable without sending a second whole document through the UI.
    pub(crate) fn snapshot_render_roots(
        &self,
        page_id: &str,
        roots: &[String],
        neutral_page_group: bool,
    ) -> Result<Engine, String> {
        let source = self
            .source_doc
            .as_ref()
            .ok_or("Load document before selecting render roots")?;
        let page = source
            .pages
            .iter()
            .find(|page| page.id == page_id)
            .ok_or("Unknown render page")?;
        let selected: std::collections::HashSet<_> = roots.iter().collect();
        if selected.len() != roots.len() {
            return Err("Render roots must be unique roots of the requested page".into());
        }
        let parents: std::collections::HashMap<_, _> = source
            .nodes
            .iter()
            .flat_map(|(id, n)| n.children.iter().map(move |child| (child, id)))
            .collect();
        let mut ancestors = std::collections::HashSet::new();
        for id in roots {
            let mut at = id;
            while !page.children.contains(at) {
                let parent = parents
                    .get(at)
                    .ok_or("Render roots must belong to the requested page")?;
                if selected.contains(parent) {
                    return Err("Overlapping render roots".into());
                }
                let n = &source.nodes[*parent];
                // The opt-in normal case is the sole empty group on a page.
                // Keep that ancestor in the scoped document; only sibling
                // visibility changes. Every interval still gets its own pixels.
                let neutral = neutral_page_group
                    && n.kind == "group"
                    && n.blend == "normal"
                    && page.children.len() == 1
                    && page.children[0] == n.id;
                if (n.blend != "pass-through" && !neutral)
                    || n.opacity != 1.
                    || n.clip
                    || n.mask
                    || n.fills.iter().any(|p| p.visible)
                    || n.strokes.iter().any(|p| p.visible)
                    || n.effects.iter().any(|e| e.visible)
                    || n.layout.is_some()
                    || n.sizing.is_some()
                    || n.constraints.is_some()
                    || n.boolean_operation.is_some()
                    || n.instance.is_some()
                    || n.instance_origin.is_some()
                    || n.component.is_some()
                    || n.component_set
                    || n.repeat.is_some()
                    || !n.bindings.is_empty()
                    || !n.variable_modes.is_empty()
                {
                    return Err("Nested render scope crosses a dependent ancestor".into());
                }
                if neutral {
                    fn independent(doc: &Document, id: &str) -> bool {
                        let Some(n) = doc.nodes.get(id) else {
                            return false;
                        };
                        if !n.visible {
                            return true;
                        }
                        if n.mask
                            || n.effects.iter().any(|e| {
                                e.visible && matches!(e.kind.as_str(), "background-blur" | "glass")
                            })
                        {
                            return false;
                        }
                        if n.blend == "normal" {
                            return true;
                        }
                        n.blend == "pass-through"
                            && n.opacity == 1.
                            && !n.clip
                            && !n.effects.iter().any(|e| e.visible)
                            && n.fills
                                .iter()
                                .filter(|p| p.visible)
                                .all(|p| p.blend == "normal")
                            && n.strokes
                                .iter()
                                .filter(|s| s.visible)
                                .all(|s| s.paint.blend == "normal")
                            && n.children.iter().all(|id| independent(doc, id))
                    }
                    if !n.children.iter().all(|id| independent(source, id)) {
                        return Err("Neutral group contains a dependent painter".into());
                    }
                }
                ancestors.insert(*parent);
                at = parent;
            }
        }
        // Hiding an ordered mask to isolate one of its consumers changes that
        // consumer's pixels. Keep the complete parent interval on the live lane.
        for siblings in std::iter::once(&page.children)
            .chain(ancestors.iter().map(|id| &source.nodes[*id].children))
        {
            if siblings
                .iter()
                .any(|id| crate::sketch_masks::starts(&source.nodes[id]))
                && siblings
                    .iter()
                    .any(|id| !selected.contains(id) && !ancestors.contains(id))
            {
                return Err("Render root scope crosses a Sketch mask chain".into());
            }
        }
        let mut scoped = self
            .snapshot_static_worker()
            .ok_or("Animated render root scope is unsupported")?;
        let mut patch = crate::editing::DocumentPatch {
            fields: Default::default(),
            nodes: Default::default(),
        };
        for id in page.children.iter().chain(
            ancestors
                .iter()
                .flat_map(|id| source.nodes[*id].children.iter()),
        ) {
            if !selected.contains(id) && !ancestors.contains(id) && source.nodes[id].visible {
                let mut node = source.nodes[id].clone();
                node.visible = false;
                patch.nodes.insert(id.clone(), Some(node));
            }
        }
        if !patch.nodes.is_empty() {
            scoped.apply_document_patch_with_damage(&patch)?;
        }
        Ok(scoped)
    }
    /// Render-only slice of one page-root parent's children. The authored
    /// document stays intact. `clip_children == false` keeps the moving layer's
    /// full bitmap so the compositor can translate it under a fixed parent clip.
    pub(crate) fn snapshot_sibling_interval(
        &self,
        page_id: &str,
        parent_id: &str,
        start: usize,
        end: usize,
        paint_parent: bool,
        clip_children: bool,
    ) -> Result<Engine, String> {
        let source = self
            .source_doc
            .as_ref()
            .ok_or("Load document before selecting a sibling interval")?;
        let page = source
            .pages
            .iter()
            .find(|page| page.id == page_id)
            .ok_or("Unknown render page")?;
        let parent = source
            .nodes
            .get(parent_id)
            .ok_or("Unknown sibling interval parent")?;
        if !page.children.contains(&parent.id) {
            return Err("Sibling interval parent must be a page root".into());
        }
        if start > end || end > parent.children.len() || (start == end && !paint_parent) {
            return Err("Invalid sibling interval".into());
        }
        let linear = parent.transform.0;
        if parent.kind != "frame" && parent.kind != "group"
            || parent.opacity != 1.
            || parent.blend != "normal"
            || parent.mask
            || parent.mask_type.is_some()
            || parent.mask_chain.is_some()
            || parent.boolean_operation.is_some()
            || parent.instance.is_some()
            || parent.instance_origin.is_some()
            || parent.component.is_some()
            || parent.component_set
            || parent.repeat.is_some()
            || parent.spatial.is_some()
            || parent.sketch_fade.is_some()
            || !parent.bindings.is_empty()
            || !parent.variable_modes.is_empty()
            || parent
                .layout
                .as_ref()
                .is_some_and(|layout| layout.mode != crate::layout::Flow::None)
            || parent.effects.iter().any(|effect| effect.visible)
            || crate::individual_stroke::node_has_visible_stroke(parent)
            || linear[1] != 0.
            || linear[2] != 0.
            || linear[0] <= 0.
            || linear[3] <= 0.
        {
            return Err("Sibling interval parent is not an isolated axis-aligned frame".into());
        }
        let redundant_mask_id = (|| -> Option<&str> {
            if !parent.clip
                || parent.radii.iter().any(|&r| r > 0.)
                || !(parent.width > 0. && parent.height > 0.)
            {
                return None;
            }
            let first_id = parent.children.first()?.as_str();
            let mask = source.nodes.get(first_id)?;
            if !mask.visible
                || !mask.mask
                || mask.mask_chain.is_some()
                || mask.mask_type.as_deref() != Some("shape")
                || mask.kind != "rectangle"
                || !mask.children.is_empty()
                || mask.network.is_some()
                || mask.vector_geometry.is_some()
                || mask.boolean_operation.is_some()
                || mask.radii.iter().any(|&r| r > 0.)
                || mask.opacity != 1.
                || mask.effects.iter().any(|e| e.visible)
                || crate::individual_stroke::node_has_visible_stroke(mask)
            {
                return None;
            }
            let m = mask.transform.0;
            if m[1] != 0.
                || m[2] != 0.
                || !(m[0] > 0. && m[3] > 0.)
                || !(mask.width > 0. && mask.height > 0.)
                || m[4] > 0.
                || m[5] > 0.
                || m[4] + mask.width * m[0] < parent.width
                || m[5] + mask.height * m[3] < parent.height
            {
                return None;
            }
            Some(first_id)
        })();
        if page.children.iter().any(|id| {
            source.nodes.get(id).is_some_and(|node| {
                node.mask || node.mask_chain.is_some() || node.mask_type.is_some()
            })
        }) || parent.children.iter().any(|id| {
            redundant_mask_id != Some(id.as_str())
                && source.nodes.get(id).is_some_and(|node| {
                    node.mask || node.mask_chain.is_some() || node.mask_type.is_some()
                })
        }) {
            return Err("Sibling interval crosses a mask".into());
        }
        if redundant_mask_id.is_some() && start == 0 && end == 1 && !clip_children {
            return Err("Sibling interval cannot isolate a redundant full-frame mask".into());
        }
        let mut scoped = self
            .snapshot_static_worker()
            .ok_or("Animated sibling interval is unsupported")?;
        let mut patch = crate::editing::DocumentPatch {
            fields: Default::default(),
            nodes: Default::default(),
        };
        for id in page.children.iter().filter(|id| id.as_str() != parent_id) {
            let Some(node) = source.nodes.get(id) else {
                continue;
            };
            if !node.visible {
                continue;
            }
            let mut hidden = node.clone();
            hidden.visible = false;
            patch.nodes.insert(id.clone(), Some(hidden));
        }
        for (index, id) in parent.children.iter().enumerate() {
            if (start..end).contains(&index) {
                continue;
            }
            let Some(node) = source.nodes.get(id) else {
                continue;
            };
            if !node.visible {
                continue;
            }
            let mut hidden = node.clone();
            hidden.visible = false;
            patch.nodes.insert(id.clone(), Some(hidden));
        }
        if !paint_parent || !clip_children {
            let mut edited = parent.clone();
            if !paint_parent {
                edited.fills.clear();
                edited.strokes.clear();
                edited.stroke_weights = None;
            }
            if !clip_children {
                edited.clip = false;
            }
            patch.nodes.insert(parent.id.clone(), Some(edited));
        }
        if !patch.nodes.is_empty() {
            scoped.apply_document_patch_with_damage(&patch)?;
        }
        Ok(scoped)
    }
    /// Render-only 3-layer painter-order split (`below` / `moving` / `above`) for
    /// a target at any clean ancestor depth (including page roots on large pages).
    /// Ancestor clips stay intact for `below`/`above` and are cleared for `moving`
    /// so the compositor translates the unclipped sprite under the static world clip.
    pub(crate) fn parse_nested_split_json(
        value: &serde_json::Value,
    ) -> Result<(String, NestedSplitPart, Vec<String>), String> {
        let split = value.as_object().ok_or("Invalid nested split")?;
        let allowed_keys = split
            .keys()
            .all(|k| matches!(k.as_str(), "target" | "part" | "excludeAbove"));
        if !allowed_keys || split.len() < 2 || split.len() > 3 {
            return Err("Invalid nested split".into());
        }
        let target = split
            .get("target")
            .and_then(|v| v.as_str())
            .ok_or("Invalid nested split")?
            .to_owned();
        let part = NestedSplitPart::parse(
            split
                .get("part")
                .and_then(|v| v.as_str())
                .ok_or("Invalid nested split")?,
        )?;
        let mut exclude_above = Vec::new();
        if let Some(raw) = split.get("excludeAbove") {
            let arr = raw.as_array().ok_or("Invalid nested split")?;
            if arr.len() > 32 {
                return Err("Invalid nested split".into());
            }
            let mut seen = HashSet::new();
            for item in arr {
                let id = item.as_str().ok_or("Invalid nested split")?;
                if id.is_empty() || !seen.insert(id) {
                    return Err("Invalid nested split".into());
                }
                exclude_above.push(id.to_owned());
            }
        }
        Ok((target, part, exclude_above))
    }

    pub(crate) fn snapshot_nested_split(
        &self,
        page_id: &str,
        target_id: &str,
        part: NestedSplitPart,
        exclude_above: &[String],
    ) -> Result<Engine, String> {
        let source = self
            .source_doc
            .as_ref()
            .ok_or("Load document before selecting a nested split")?;
        let page = source
            .pages
            .iter()
            .find(|page| page.id == page_id)
            .ok_or("Unknown render page")?;
        let target = source
            .nodes
            .get(target_id)
            .ok_or("Unknown nested split target")?;
        if !target.visible {
            return Err("Nested split target must be visible".into());
        }
        let mut parent_of: HashMap<&str, (&str, usize)> = HashMap::new();
        for (pid, node) in &source.nodes {
            for (idx, cid) in node.children.iter().enumerate() {
                if parent_of
                    .insert(cid.as_str(), (pid.as_str(), idx))
                    .is_some()
                {
                    return Err("Duplicate parent in nested split".into());
                }
            }
        }
        let mut chain_rev: Vec<(&str, usize)> = Vec::new();
        let mut cursor = target_id;
        let mut seen = HashSet::new();
        while !page.children.iter().any(|id| id == cursor) {
            if chain_rev.len() >= 32 || !seen.insert(cursor) {
                return Err("Nested split exceeds safe ancestor depth".into());
            }
            let Some(&(pid, child_idx)) = parent_of.get(cursor) else {
                return Err("Nested split target is not on this page".into());
            };
            chain_rev.push((pid, child_idx));
            cursor = pid;
        }
        let root_id = cursor;
        let root_positions: Vec<usize> = page
            .children
            .iter()
            .enumerate()
            .filter_map(|(i, id)| (id == root_id).then_some(i))
            .collect();
        if root_positions.len() != 1 {
            return Err("Nested split root must appear once on page".into());
        }
        let root_idx = root_positions[0];
        chain_rev.reverse();
        let chain = chain_rev;
        let has_mask = |id: &str| source.nodes.get(id).is_some_and(|node| node.mask);
        if page.children.iter().any(|id| has_mask(id)) {
            return Err("Nested split crosses a page mask".into());
        }
        for &(anc_id, child_idx) in &chain {
            let anc = source
                .nodes
                .get(anc_id)
                .ok_or("Missing nested split ancestor")?;
            let linear = anc.transform.0;
            let rounded_clip = anc.clip
                && (anc.corner_radius > 0.
                    || anc.radii.iter().any(|&r| r > 0.)
                    || anc.corner_style.is_some()
                    || anc
                        .corner_styles
                        .as_ref()
                        .is_some_and(|s| s.iter().any(Option::is_some)));
            if (anc.kind != "frame" && anc.kind != "group")
                || !anc.visible
                || anc.opacity != 1.
                || (anc.blend != "normal" && anc.blend != "pass-through")
                || anc.mask
                || anc.boolean_operation.is_some()
                || anc.repeat.is_some()
                || anc.spatial.is_some()
                || anc.sketch_fade.is_some()
                || anc.effects.iter().any(|effect| effect.visible)
                || crate::individual_stroke::node_has_visible_stroke(anc)
                || rounded_clip
                || linear[1] != 0.
                || linear[2] != 0.
                || linear[0] <= 0.
                || linear[3] <= 0.
                || child_idx >= anc.children.len()
            {
                return Err(
                    "Nested split ancestor is not an isolated axis-aligned container".into(),
                );
            }
            if anc.children.iter().any(|id| has_mask(id)) {
                return Err("Nested split crosses an ancestor mask".into());
            }
        }
        let mut scoped = self
            .snapshot_static_worker()
            .ok_or("Animated nested split is unsupported")?;
        let mut patch = crate::editing::DocumentPatch {
            fields: Default::default(),
            nodes: Default::default(),
        };
        let hide = |patch: &mut crate::editing::DocumentPatch, id: &str| {
            if let Some(node) = source.nodes.get(id) {
                if node.visible {
                    let mut hidden = node.clone();
                    hidden.visible = false;
                    patch.nodes.insert(id.to_owned(), Some(hidden));
                }
            }
        };
        let strip_ancestor =
            |patch: &mut crate::editing::DocumentPatch, anc_id: &str, clear_clip: bool| {
                if let Some(anc) = source.nodes.get(anc_id) {
                    let mut edited = anc.clone();
                    edited.fills.clear();
                    edited.strokes.clear();
                    edited.stroke_weights = None;
                    if clear_clip {
                        edited.clip = false;
                    }
                    patch.nodes.insert(anc.id.clone(), Some(edited));
                }
            };
        let mut above_candidates: HashSet<&str> = HashSet::new();
        for id in &page.children[root_idx + 1..] {
            above_candidates.insert(id.as_str());
        }
        for &(anc_id, child_idx) in &chain {
            let anc = &source.nodes[anc_id];
            for id in &anc.children[child_idx + 1..] {
                above_candidates.insert(id.as_str());
            }
        }
        let mut exclude_set: HashSet<&str> = HashSet::new();
        for id in exclude_above {
            if !above_candidates.contains(id.as_str()) || !exclude_set.insert(id.as_str()) {
                return Err("Invalid nested split excludeAbove".into());
            }
        }
        match part {
            NestedSplitPart::Below => {
                for id in &page.children[root_idx + 1..] {
                    if !exclude_set.contains(id.as_str()) {
                        hide(&mut patch, id);
                    }
                }
                if chain.is_empty() {
                    hide(&mut patch, &page.children[root_idx]);
                } else {
                    for (depth, &(anc_id, child_idx)) in chain.iter().enumerate() {
                        let anc = &source.nodes[anc_id];
                        let from = if depth + 1 == chain.len() {
                            child_idx
                        } else {
                            child_idx + 1
                        };
                        for id in &anc.children[from..] {
                            if id == target_id || !exclude_set.contains(id.as_str()) {
                                hide(&mut patch, id);
                            }
                        }
                    }
                }
            }
            NestedSplitPart::Moving => {
                for (i, id) in page.children.iter().enumerate() {
                    if i != root_idx {
                        hide(&mut patch, id);
                    }
                }
                for &(anc_id, child_idx) in &chain {
                    let anc = &source.nodes[anc_id];
                    for (i, id) in anc.children.iter().enumerate() {
                        if i != child_idx {
                            hide(&mut patch, id);
                        }
                    }
                    strip_ancestor(&mut patch, anc_id, true);
                }
            }
            NestedSplitPart::Above => {
                for id in &page.children[..root_idx] {
                    hide(&mut patch, id);
                }
                if chain.is_empty() {
                    hide(&mut patch, &page.children[root_idx]);
                } else {
                    for (depth, &(anc_id, child_idx)) in chain.iter().enumerate() {
                        let anc = &source.nodes[anc_id];
                        let to = if depth + 1 == chain.len() {
                            child_idx + 1
                        } else {
                            child_idx
                        };
                        for id in &anc.children[..to] {
                            hide(&mut patch, id);
                        }
                        strip_ancestor(&mut patch, anc_id, false);
                    }
                }
                for id in exclude_above {
                    hide(&mut patch, id);
                }
            }
        }
        if !patch.nodes.is_empty() {
            scoped.apply_document_patch_with_damage(&patch)?;
        }
        Ok(scoped)
    }
    /// Renew a native lane certificate after ordered patches. Compare the full
    /// canonical authored representation, including float spelling/sign and
    /// array order. IDs, revisions and approximate hashes are not evidence.
    pub(crate) fn snapshot_static_worker_matching(&self, json: &str) -> Option<Engine> {
        if crate::capacity::check_document_bytes(json.len()).is_err() {
            return None;
        }
        let source = self.source_doc.as_ref()?;
        if !source.animations.is_empty() || self.animation_sample.is_some() {
            return None;
        }
        let candidate: Document = serde_json::from_str(json).ok()?;
        if candidate.nodes.len() != source.nodes.len()
            || candidate.pages.len() != source.pages.len()
        {
            return None;
        }
        struct BoundedBytes(Vec<u8>);
        impl std::io::Write for BoundedBytes {
            fn write(&mut self, chunk: &[u8]) -> std::io::Result<usize> {
                if self.0.len().saturating_add(chunk.len()) > crate::capacity::document_byte_limit()
                {
                    return Err(std::io::Error::other(
                        "snapshot exceeds document byte budget",
                    ));
                }
                self.0.extend_from_slice(chunk);
                Ok(chunk.len())
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }
        let mut encoded = BoundedBytes(Vec::new());
        serde_json::to_writer(&mut encoded, &candidate).ok()?;
        let bytes = encoded.0;
        struct EqualBytes<'a> {
            bytes: &'a [u8],
            offset: usize,
        }
        impl std::io::Write for EqualBytes<'_> {
            fn write(&mut self, chunk: &[u8]) -> std::io::Result<usize> {
                let end = self
                    .offset
                    .checked_add(chunk.len())
                    .ok_or_else(|| std::io::Error::other("snapshot mismatch"))?;
                if self.bytes.get(self.offset..end) != Some(chunk) {
                    return Err(std::io::Error::other("snapshot mismatch"));
                }
                self.offset = end;
                Ok(chunk.len())
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }
        let mut equal = EqualBytes {
            bytes: &bytes,
            offset: 0,
        };
        serde_json::to_writer(&mut equal, source).ok()?;
        if equal.offset != bytes.len() {
            return None;
        }
        self.snapshot_static_worker()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum NestedSplitPart {
    Below,
    Moving,
    Above,
}

impl NestedSplitPart {
    pub(crate) fn parse(raw: &str) -> Result<Self, String> {
        match raw {
            "below" => Ok(Self::Below),
            "moving" => Ok(Self::Moving),
            "above" => Ok(Self::Above),
            _ => Err("Invalid nested split part".into()),
        }
    }
}

impl crate::tiled_renderer::TileRasterizer for Engine {
    fn rasterize_tile(
        &mut self,
        request: &crate::tiled_renderer::TileRequest,
    ) -> Result<Vec<u8>, String> {
        let (x, y, w, h) =
            request
                .clip
                .unwrap_or((0, 0, request.options.width, request.options.height));
        self.render_device_rect_once(&request.options, x, y, w, h)
    }
}

impl crate::tiled_renderer::TileRasterSource for Engine {
    fn content_revision(&self) -> u64 {
        Engine::content_revision(self)
    }

    fn prepare(&mut self, options: &RenderOptions) -> Result<(), String> {
        self.prepare_frame(options)?;
        self.resolve_layout_for_page(&options.page_id)?;
        Ok(())
    }

    fn admit_tile(&mut self, request: &crate::tiled_renderer::TileRequest) -> Result<(), String> {
        if request.options.raster_profile != crate::fidelity::RasterProfile::Analytic
            || self.color_settings().is_some()
        {
            return Ok(());
        }
        // A page with no backdrop reader cannot emit any padding term; the
        // cached page proof replaces the structural walks `tile_backdrop_padding`
        // would otherwise run for every admitted tile.
        if !self.page_has_backdrop_effects(&request.options.page_id)? {
            return Ok(());
        }
        let tile = crate::math::Rect::new(0, 0, request.options.width, request.options.height);
        let _padding = crate::export::tile_backdrop_padding(self, &request.options, tile)?;
        Ok(())
    }

    fn spawn_worker(&self) -> Option<Box<dyn crate::tiled_renderer::TileRasterizer + Send>> {
        Some(Box::new(self.snapshot_worker()))
    }
}
impl std::ops::Deref for AccountedMask {
    type Target = Mask;
    fn deref(&self) -> &Mask {
        &self.mask
    }
}
#[derive(Clone, Copy)]
struct BackdropCapture {
    input: Rect,
    samples: Rect,
}

// A backdrop dependency region and a pointwise storage band have different
// sampling contracts. A band never changes the enclosing paint domain.
#[derive(Clone, Copy)]
enum NodeWindow {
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

struct Painter<'a> {
    concealed_glass: &'a HashSet<String>,
    parents: Option<&'a crate::render_index::Parents>,
    doc: &'a Document,
    prepared: &'a HashMap<String, Prepared>,
    images: &'a mut Images,
    image_planes: &'a mut crate::image_plane::ImagePlaneCache,
    stats: &'a mut Stats,
    budget: Budget,
    extent: Rect,
    viewport: Rect,
    compatible: bool,
    coverage_compatible: bool,
    profile: crate::fidelity::RasterProfile,
    interactive_effects: bool,
    display_degrade: bool,
    sketch_reduced_group: Option<&'a Node>,
    clipped_export_target: bool,
    png_region: bool,
    png_frame: Option<Rect>,
    flush_backdrop_frame: Option<&'a Node>,
    compact_export_groups: bool,
    sample: Option<usize>,
    /// Group opacity applied after the measured gradient's RGBA8 stage.
    /// Paint opacity stays inside the gradient sample when this is absent.
    post_byte_opacity: Option<f32>,
    raster_workspace: RasterWorkspace,
    pose_prefix: Option<&'a mut PosePrefix>,
    settled_cuts: Arc<Mutex<SettledCuts>>,
    prefix_view: PrefixView,
    prefix_allocations: Vec<Allocation>,
    false_half_fixes: Vec<crate::fidelity::FalseHalfFix>,
    /// Tints inherited from Sketch groups/instances. They paint on each child's
    /// own material before that child's shadows, so a tinted group does not
    /// recolour descendant shadows.
    inherited_tints: Vec<(Pixel, String)>,
    /// Per-frame regional dependency proofs keyed by immutable node address.
    /// The document cannot change while a Painter is alive.
    regional_classes: std::cell::RefCell<HashMap<usize, RegionalClass>>,
}

#[derive(Clone, Copy)]
struct RegionalClass {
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

/// Replay is restricted to one axis-aligned rectangular root clip. Retain the
/// renderer's actual per-AA coverage instead of clipping to the leaf or using
/// the root's conservative integer AABB at fractional frame boundaries.
fn texture_clip_rectangle(mask: &impl Coverage, viewport: Rect) -> Result<Rect, String> {
    let region = mask.rect().intersect(viewport);
    let mut bounds = None::<Rect>;
    let mut count = 0;
    for y in region.y..region.bottom() {
        for x in region.x..region.right() {
            match mask.at(x, y) {
                0. => (),
                1. => {
                    count += 1;
                    let pixel = Rect::new(x, y, 1, 1);
                    bounds = Some(bounds.map_or(pixel, |b| b.union(pixel)));
                }
                _ => return Err("Texture replay requires a binary rectangular parent clip".into()),
            }
        }
    }
    let result = bounds.unwrap_or(Rect::new(region.x, region.y, 0, 0));
    if result.pixels() != count {
        return Err("Texture replay parent clip is not rectangular".into());
    }
    Ok(result)
}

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

fn fill_opaque_row(
    mask: &(impl Coverage + Sync),
    y: i32,
    origin_x: i32,
    row: &mut [Pixel],
    src: Pixel,
) -> usize {
    let mut x = 0usize;
    let mut shaded = 0usize;
    while x < row.len() {
        let coverage = mask.at(origin_x + x as i32, y);
        if coverage <= 0. {
            x += 1;
            continue;
        }
        if coverage == 1. {
            let start = x;
            x += 1;
            while x < row.len() && mask.at(origin_x + x as i32, y) == 1. {
                x += 1;
            }
            row[start..x].fill(src);
            shaded += x - start;
        } else {
            row[x] = crate::blend::over_mode(
                row[x],
                src.opacity(coverage),
                crate::blend::BlendMode::Normal,
            );
            shaded += 1;
            x += 1;
        }
    }
    shaded
}

fn shade_shared_row(
    mask: &(impl Coverage + Sync),
    shared: &crate::paint::SharedPaint<'_>,
    flags: &SharedShade,
    y: i32,
    origin_x: i32,
    row: &mut [Pixel],
) -> usize {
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
    fn paint_siblings(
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
        if n.passes_backdrop()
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
            let child = self.doc.nodes[&child_id].clone();
            let paint = child
                .fills
                .iter()
                .find(|paint| paint.visible && paint.opacity > 0.)
                .expect("opaque measured gradient")
                .clone();
            let child_fill = self.rasterize_bundle(&child_fill_path, child_bounds, false)?;
            let group_fill = group_fill_path
                .as_ref()
                .map(|path| self.rasterize_bundle(path, r, false))
                .transpose()?;
            for sample in 0..4 {
                self.sample = Some(sample);
                self.post_byte_opacity = Some(opacity);
                let painted = self.paint(
                    &child,
                    &paint,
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
        let passthrough = n.passes_backdrop();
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
            let resolved_glass = fx.evaluated_glass();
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
                                        if self.profile == crate::fidelity::RasterProfile::FigmaMcp {
                                            *pixel = crate::effects::figma_dithered_pixel(
                                                *pixel, x0 + x as i32, y0 + y as i32, self.profile,
                                            )?;
                                            continue;
                                        }
                                        let phase = [
                                            (x0 + x as i32).rem_euclid(512) as u32,
                                            (y0 + y as i32).rem_euclid(512) as u32,
                                        ];
                                        let noise = crate::figma_gradient::dither_offset(phase)
                                            .map_err(|error| error.to_string())?;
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
                        background = effects::glass_unmasked(
                            &background,
                            &geometry,
                            crate::material::GlassMaterial::new(fx, scale),
                            self.compatible,
                        )?;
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
                                    return crate::optics::render_captured_with_raster(
                                        &background,
                                        replay,
                                        shape,
                                        m,
                                        glass,
                                        sample,
                                        self.viewport,
                                        self.profile.is_software(),
                                    );
                                }
                                crate::optics::render_with_raster(
                                    &background,
                                    shape,
                                    m,
                                    glass,
                                    Some(sample),
                                    !self.compatible,
                                    self.profile.is_software(),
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

    fn rasterize_bundle(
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

    fn allocate(&mut self, rect: Rect) -> Result<Surface, String> {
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
    fn paint(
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
        let mut columns = Vec::with_capacity(width);
        for x in area.x..area.right() {
            columns.push(plain.x_sample(x as f64 + sx));
        }
        let image = Arc::clone(plain.surface());
        let reuse_plane = key
            .as_ref()
            .is_some_and(|key| self.image_planes.has(&image, key));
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
        for y in area.y..area.bottom() {
            let row = plain.y_sample(y as f64 + sy);
            let iy = phase_y.and_then(|(floor, _)| y.checked_sub(floor));
            for (i, x) in (area.x..area.right()).enumerate() {
                let color = if reuse_plane {
                    let ix = phase_x.and_then(|(floor, _)| x.checked_sub(floor));
                    match (key.as_ref(), ix, iy) {
                        (Some(key), Some(ix), Some(iy)) => self
                            .image_planes
                            .reuse(&image, key, ix, iy, columns[i].q_bits, row.q_bits)
                            .unwrap_or_else(|| plain.pixel(&columns[i], &row)),
                        _ => plain.pixel(&columns[i], &row),
                    }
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
        let separate_outer_shadows = n.has_blended_outer_shadow();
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
                let paint_alpha = if knock_out {
                    n.effective_shadow_paint_alpha(self.doc.color_management)
                } else {
                    1.
                };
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
            && !n.passes_backdrop()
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
            let passes = n.passes_backdrop();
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
    fn bounded_node(&self, id: &str) -> bool {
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
    fn backdrop_input(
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
        let input = if n.passes_backdrop() { working } else { output };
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
    fn node_region(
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
        if n.passes_backdrop() {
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
        } else if let Some(coverage) = backdrop_coverage {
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
                    // original opaque pixels under the filtered transparent edge.
                    let cov = coverage.at(x, y);
                    let bg_cov = if self.compatible { cov } else { cov * cov };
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
    ) -> Result<Option<(Surface, Option<AccountedMask>, Vec<(Surface, String)>)>, String> {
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
            && !n.passes_backdrop()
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
        let passthrough = n.passes_backdrop();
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
        let mut progressive_backdrop = false;
        if let Some(fx) = n.backdrop_effect().filter(|fx| {
            apply_effects && !(self.display_degrade && effect_exceeds_display_budget(fx, scale, r))
        }) {
            let resolved_glass = fx.evaluated_glass();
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
                        for column in 0..capture.w {
                            let p =
                                Point::new(x + f64::from(column) + 0.5, y + f64::from(row) + 0.5);
                            surface.pixels[row as usize * capture.w as usize + column as usize] =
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
                    for py in r.y..r.bottom() {
                        for px in r.x..r.right() {
                            let sx = (f64::from(px) + 0.5 - x).clamp(0.5, w - 0.5);
                            let sy = (f64::from(py) + 0.5 - y).clamp(0.5, h - 0.5);
                            let c = fill.at(px, py);
                            let weight = if square_coverage { c * c } else { c };
                            layer.pixels[r.index(px, py).expect("backdrop coverage")] =
                                filtered.sample_linear(sx, sy).opacity(weight);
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
                } else if fx.sketch_backdrop && fx.kind == "glass" {
                    let copy = effects::copy_region(target, r)?;
                    effects::gaussian_backdrop(
                        copy,
                        fx.sketch_backdrop_sigma(scale),
                        self.compatible,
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
                }
                let background = if let Some((shape, glass)) =
                    crate::optics::GlassShape::from_node(n).zip(resolved_glass.as_ref())
                {
                    let shade = nonzero_coverage_bounds(&fill).unwrap_or(r);
                    let (domain, output) = if bounded && frost.is_none() {
                        (basis, shade)
                    } else {
                        (blurred.rect, shade.intersect(blurred.rect))
                    };
                    if output.empty() {
                        blurred.new_like(output)?
                    } else {
                        crate::optics::render_region_with_raster(
                            &blurred,
                            domain,
                            output,
                            shape,
                            m,
                            glass,
                            None,
                            !self.compatible,
                            false,
                        )?
                    }
                } else if fx.kind == "glass" {
                    let mut geometry = self.allocate(r)?;
                    for y in r.y..r.bottom() {
                        for x in r.x..r.right() {
                            geometry.pixels[r.index(x, y).expect("in-bounds glass geometry")] =
                                Pixel([fill.at(x, y); 4]);
                        }
                    }
                    effects::glass_unmasked(
                        &blurred,
                        &geometry,
                        crate::material::GlassMaterial::new(fx, scale),
                        self.compatible,
                    )?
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
            let luminance = mask_id.is_some_and(|id| {
                self.doc.nodes[id].mask_type.as_deref() == Some("luminance")
            });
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
        let separate_outer_shadows = apply_effects && n.has_blended_outer_shadow();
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
                    let paint_alpha = if knock_out {
                        n.effective_shadow_paint_alpha(self.doc.color_management)
                    } else {
                        1.
                    };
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
                    layer = if let Some(t) = &fx.texture {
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
                    }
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
            progressive_backdrop.then_some(fill),
            under_shadows,
        )))
    }
}

#[cfg(test)]
#[path = "renderer_tests/solid_quantization.rs"]
mod solid_quantization_tests;

#[cfg(test)]
#[path = "renderer_tests/memory.rs"]
mod memory_tests;

#[cfg(test)]
#[path = "renderer_tests/gpu_ledger.rs"]
mod gpu_ledger_tests;

#[cfg(test)]
#[path = "renderer_tests/export_metadata.rs"]
mod export_metadata_tests;

#[cfg(test)]
#[path = "renderer_tests/translation_retention.rs"]
mod translation_retention_tests;

#[cfg(test)]
#[path = "renderer_tests/sibling_interval.rs"]
mod sibling_interval_tests;

#[cfg(test)]
#[path = "renderer_tests/nested_instance_drag.rs"]
mod nested_instance_drag_tests;

#[cfg(test)]
#[path = "renderer_tests/instance_drag.rs"]
mod instance_drag_tests;

#[cfg(test)]
#[path = "renderer_tests/linear_tile_residency.rs"]
mod linear_tile_residency_tests;

#[cfg(test)]
#[path = "renderer_tests/cpu_frame.rs"]
mod cpu_frame_tests;

#[cfg(test)]
#[path = "renderer_tests/plain_root_cull.rs"]
mod plain_root_cull_tests;

#[cfg(test)]
#[path = "renderer_tests/exact_viewport.rs"]
mod exact_viewport_tests;

#[cfg(test)]
#[path = "renderer_tests/document_admission.rs"]
mod document_admission_tests;

#[cfg(test)]
mod image_payload_owner_tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn equal_image_payloads_share_storage_without_changing_document_bytes() {
        let uri = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a14cAAAAASUVORK5CYII=";
        let value = json!({"schemaVersion":16,"id":"images","name":"images","pages":[{"id":"p","name":"p","children":["a","b"],"background":"#ffffff"}],"nodes":{
            "a":{"id":"a","kind":"rectangle","width":10,"height":10,"fills":[{"kind":"image","color":"#ffffff","image":uri}]},
            "b":{"id":"b","kind":"rectangle","width":10,"height":10,"fills":[{"kind":"image","color":"#ffffff","image":uri}]}
        }});
        let document: Document = serde_json::from_value(value).unwrap();
        let before = serde_json::to_vec(&document).unwrap();
        assert_ne!(
            document.nodes["a"].fills[0]
                .image
                .as_ref()
                .unwrap()
                .as_ptr(),
            document.nodes["b"].fills[0]
                .image
                .as_ref()
                .unwrap()
                .as_ptr()
        );
        let mut engine = Engine::new();
        engine.install_document(document).unwrap();
        let stored = engine.doc.as_ref().unwrap();
        assert_eq!(
            stored.nodes["a"].fills[0].image.as_ref().unwrap().as_ptr(),
            stored.nodes["b"].fills[0].image.as_ref().unwrap().as_ptr()
        );
        assert_eq!(serde_json::to_vec(&**stored).unwrap(), before);
    }
}

/// Page-root translations share one world delta. Device coverage can reuse
/// the previous scanline program only when that delta lands on whole pixels
/// of the camera that compiled those programs.
fn integer_page_root_device_shift(
    source: &Document,
    transforms: &std::collections::BTreeMap<String, Transform>,
    page_roots: &HashSet<String>,
    zoom: Option<f64>,
) -> Option<(i32, i32)> {
    let zoom = zoom.filter(|zoom| zoom.is_finite() && *zoom > 0.)?;
    let mut delta: Option<(f64, f64)> = None;
    for (id, next) in transforms {
        if !page_roots.contains(id) {
            return None;
        }
        let old = &source.nodes.get(id)?.transform;
        let (dx, dy) = (next.0[4] - old.0[4], next.0[5] - old.0[5]);
        if let Some((px, py)) = delta {
            if (dx - px).abs() > 1e-9 || (dy - py).abs() > 1e-9 {
                return None;
            }
        } else {
            delta = Some((dx, dy));
        }
    }
    let (dx, dy) = delta?;
    let (sx, sy) = (dx * zoom, dy * zoom);
    let (rx, ry) = (sx.round(), sy.round());
    if !sx.is_finite()
        || !sy.is_finite()
        || (sx - rx).abs() > 1e-6
        || (sy - ry).abs() > 1e-6
        || rx.abs() > i32::MAX as f64
        || ry.abs() > i32::MAX as f64
    {
        return None;
    }
    let shift = (rx as i32, ry as i32);
    (shift != (0, 0)).then_some(shift)
}

#[cfg(all(test, not(target_arch = "wasm32")))]
mod source_load_measurement_tests {
    use super::*;
    #[test]
    fn indexed_source_load_keeps_validation_without_granting_an_unmeasured_edit_receipt() {
        let document:Document=serde_json::from_value(serde_json::json!({"schemaVersion":20,"id":"source","name":"source","pages":[{"id":"p","name":"p","children":["n"],"background":"#ffffff"}],
            "nodes":{"n":{"id":"n","kind":"rectangle","width":10,"height":20,"fills":[{"kind":"solid","color":"#abcdef"}]}}})).unwrap();
        let mut native = Engine::new();
        crate::capacity::with_source_storage_scope(true, || {
            native.load_source_document(document.clone())
        })
        .unwrap();
        assert!(native.source_doc_bytes.is_none());
        assert!(native.retained_source_size.is_none());
        let mut ordinary = Engine::new();
        ordinary
            .load_document(&serde_json::to_string(&document).unwrap())
            .unwrap();
        assert!(ordinary.source_doc_bytes.is_some());
        let mut invalid = document.clone();
        invalid.nodes.get_mut("n").unwrap().width = -1.;
        assert!(
            crate::capacity::with_source_storage_scope(true, || native
                .load_source_document(invalid))
            .is_err()
        );
        assert_eq!(native.source_doc.as_deref(), Some(&document));
    }
}

#[cfg(all(test, not(target_arch = "wasm32")))]
mod r10_effects_rendering_tests {
    use super::*;
    use serde_json::json;

    fn render_doc(doc: serde_json::Value, width: u32, height: u32, profile: &str) -> Vec<u8> {
        let mut engine = Engine::new();
        engine.load_document(&doc.to_string()).unwrap();
        let options: RenderOptions = serde_json::from_value(json!({
            "pageId": "p",
            "width": width,
            "height": height,
            "view": { "x": 0.0, "y": 0.0, "zoom": 1.0 },
            "transparent": true,
            "grid": false,
            "rasterProfile": profile
        }))
        .unwrap();
        engine.render(&options).unwrap()
    }

    fn px(buf: &[u8], width: u32, x: u32, y: u32) -> [u8; 4] {
        let i = ((y * width + x) * 4) as usize;
        [buf[i], buf[i + 1], buf[i + 2], buf[i + 3]]
    }

    #[test]
    fn r10_progressive_layer_blur_varies_smoothly_and_supports_normalized_counts() {
        let make_frame = |blur_fx: serde_json::Value| {
            json!({
                "schemaVersion": 38,
                "id": "prog",
                "name": "prog",
                "pages": [{"id": "p", "name": "p", "children": ["f"], "background": "#ffffff"}],
                "nodes": {
                    "f": {
                        "id": "f", "kind": "frame", "width": 100.0, "height": 100.0, "clip": true,
                        "fills": [{"kind": "solid", "color": "#000000"}],
                        "children": ["l"],
                        "effects": [blur_fx]
                    },
                    "l": {
                        "id": "l", "kind": "rectangle", "width": 50.0, "height": 100.0,
                        "fills": [{"kind": "solid", "color": "#ffffff"}]
                    }
                }
            })
        };
        for profile in ["figma", "analytic"] {
            let uniform4 = render_doc(
                make_frame(
                    json!({"kind": "blur", "radius": 4.0, "color": "#000000", "visible": true}),
                ),
                100,
                100,
                profile,
            );
            let uniform24 = render_doc(
                make_frame(
                    json!({"kind": "blur", "radius": 24.0, "color": "#000000", "visible": true}),
                ),
                100,
                100,
                profile,
            );
            // Figma encoding: radius=1, startCount=4, endCount=24
            let prog = render_doc(
                make_frame(json!({
                    "kind": "blur", "radius": 1.0, "color": "#000000", "visible": true,
                    "gradientBlur": {"start": [50.0, 0.0], "end": [50.0, 100.0], "startCount": 4.0, "endCount": 24.0, "smooth": true}
                })),
                100,
                100,
                profile,
            );
            // At y=10 (near start), x=48 (2px left of white/black step) must be close to 4px blur, NOT saturated to 24px!
            let u4_top = px(&uniform4, 100, 48, 10)[0] as i32;
            let u24_top = px(&uniform24, 100, 48, 10)[0] as i32;
            let p_top = px(&prog, 100, 48, 10)[0] as i32;
            let p_bot = px(&prog, 100, 48, 90)[0] as i32;
            assert!(
                (p_top - u4_top).abs() < 35 && p_top > u24_top + 25,
                "[{profile}] top saturated: p_top={p_top} u4={u4_top} u24={u24_top}"
            );
            assert!(
                p_top > p_bot + 20,
                "[{profile}] blur did not increase from top to bottom: p_top={p_top} p_bot={p_bot}"
            );

            // Normalized encoding: radius=24, startCount=0, endCount=1 must blur near bottom (not 0% blur).
            let norm = render_doc(
                make_frame(json!({
                    "kind": "blur", "radius": 24.0, "color": "#000000", "visible": true,
                    "gradientBlur": {"start": [50.0, 0.0], "end": [50.0, 100.0], "startCount": 0.0, "endCount": 1.0, "smooth": true}
                })),
                100,
                100,
                profile,
            );
            let n_top = px(&norm, 100, 48, 5)[0];
            let n_bot = px(&norm, 100, 48, 90)[0];
            assert!(
                n_top >= 230 && n_bot < 200,
                "[{profile}] normalized 0..1 progressive blur failed: n_top={n_top} n_bot={n_bot}"
            );
        }
    }

    #[test]
    fn r10_shadow_knockout_applies_to_clipped_frames_containers_and_gradients() {
        let shadow = json!({
            "kind": "shadow", "visible": true, "x": 0.0, "y": 0.0, "radius": 0.0, "spread": 10.0,
            "color": "#ff0000", "opacity": 1.0, "showShadowBehindNode": false
        });
        let cases = [
            (
                "clipped-frame",
                json!({
                    "n": {
                        "id": "n", "kind": "frame", "width": 60.0, "height": 60.0, "clip": true,
                        "transform": [1.0, 0.0, 0.0, 1.0, 20.0, 20.0],
                        "fills": [{"kind": "solid", "color": "#0000ff", "opacity": 0.5}],
                        "effects": [shadow]
                    }
                }),
            ),
            (
                "frame-with-child",
                json!({
                    "n": {
                        "id": "n", "kind": "frame", "width": 60.0, "height": 60.0, "clip": true,
                        "transform": [1.0, 0.0, 0.0, 1.0, 20.0, 20.0],
                        "fills": [{"kind": "solid", "color": "#0000ff", "opacity": 0.5}],
                        "children": ["c"],
                        "effects": [shadow]
                    },
                    "c": {
                        "id": "c", "kind": "rectangle", "width": 10.0, "height": 10.0,
                        "fills": [{"kind": "solid", "color": "#00ff00"}]
                    }
                }),
            ),
            (
                "gradient-rect",
                json!({
                    "n": {
                        "id": "n", "kind": "rectangle", "width": 60.0, "height": 60.0,
                        "transform": [1.0, 0.0, 0.0, 1.0, 20.0, 20.0],
                        "fills": [{
                            "kind": "linear", "color": "#0000ff", "opacity": 0.5, "angle": 0.0,
                            "stops": [{"offset": 0.0, "color": "#0000ff"}, {"offset": 1.0, "color": "#0000ff"}]
                        }],
                        "effects": [shadow]
                    }
                }),
            ),
        ];
        for (label, nodes) in cases {
            let doc = json!({
                "schemaVersion": 4, "id": label, "name": label,
                "pages": [{"id": "p", "name": "p", "children": ["n"], "background": "#ffffff"}],
                "nodes": nodes
            });
            let rgba = render_doc(doc, 100, 100, "figma");
            // Interior (50, 50) must have NO red shadow bleeding behind translucent blue fill!
            let inside = px(&rgba, 100, 50, 50);
            assert!(
                inside[0] == 0 && inside[2] >= 250 && (inside[3] as i32 - 128).abs() <= 2,
                "[{label}] red shadow leaked behind translucent fill: inside={inside:?}"
            );
            // Outer spread ring (15, 50) must have full-opacity red shadow (not halved to 128)!
            let outside = px(&rgba, 100, 15, 50);
            assert_eq!(
                outside,
                [255, 0, 0, 255],
                "[{label}] outer shadow was attenuated: outside={outside:?}"
            );
        }
    }

    #[test]
    fn r10_zoom_blur_outset_keeps_off_center_rays_continuous_and_bounded() {
        let doc = json!({
            "schemaVersion": 38, "id": "zoom", "name": "zoom",
            "pages": [{"id": "p", "name": "p", "children": ["r"], "background": "#ffffff"}],
            "nodes": {
                "r": {
                    "id": "r", "kind": "rectangle", "width": 400.0, "height": 100.0,
                    "transform": [1.0, 0.0, 0.0, 1.0, 20.0, 50.0],
                    "fills": [{"kind": "solid", "color": "#ff0000"}],
                    "effects": [{
                        "kind": "zoom-blur", "color": "#000000", "visible": true,
                        "zoomBlur": {"center": [0.0, 0.5], "amount": 40.0}
                    }]
                }
            }
        });
        let rgba = render_doc(doc, 720, 200, "analytic");
        // Previously clipped at x=420+122=542 (alpha dropped from ~147 to 0 at x=545).
        let before = px(&rgba, 720, 540, 100);
        let after = px(&rgba, 720, 560, 100);
        assert!(
            before[3] > 50 && after[3] > 50 && (before[3] as i32 - after[3] as i32).abs() < 40,
            "zoom blur ray hard-clipped: before(540)={before:?} after(560)={after:?}"
        );
        // Host safety budget: extreme zoom blur stays capped cleanly.
        let extreme: Node = serde_json::from_value(json!({
            "id": "x", "kind": "rectangle", "width": 400.0, "height": 100.0,
            "effects": [{"kind": "zoom-blur", "color": "#000000", "visible": true, "zoomBlur": {"center": [-100.0, 0.5], "amount": 1000.0}}]
        }))
        .unwrap();
        let outset = extreme.effect_outset(1.0);
        assert!(
            outset.is_finite() && outset <= 3005.0,
            "unbounded outset={outset}"
        );
    }

    #[test]
    fn r10_duotone_noise_opacity_zero_emits_zero_secondary_noise() {
        let doc = json!({
            "schemaVersion": 4, "id": "duo", "name": "duo",
            "pages": [{"id": "p", "name": "p", "children": ["r"], "background": "#ffffff"}],
            "nodes": {
                "r": {
                    "id": "r", "kind": "rectangle", "width": 64.0, "height": 64.0,
                    "fills": [{"kind": "solid", "color": "#000000"}],
                    "effects": [{
                        "kind": "noise", "visible": true,
                        "color": "#ff0000", "opacity": 0.0,
                        "noise": {
                            "mode": "duotone", "density": 1.0,
                            "noiseSize": [2.0, 2.0], "secondaryColor": "#00ff00"
                        }
                    }]
                }
            }
        });
        let rgba = render_doc(doc, 64, 64, "figma");
        let max_g = rgba.chunks_exact(4).map(|p| p[1]).max().unwrap_or(0);
        let max_r = rgba.chunks_exact(4).map(|p| p[0]).max().unwrap_or(0);
        assert_eq!(
            (max_r, max_g),
            (0, 0),
            "duotone noise leaked with opacity=0"
        );
    }

    #[test]
    fn r10_sketch_fade_subpixel_unrotated_edge_preserves_coverage() {
        let make = |with_fade: bool| {
            let mut node = json!({
                "id": "r", "kind": "rectangle", "width": 20.0, "height": 20.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 10.5, 10.0],
                "fills": [{"kind": "solid", "color": "#ff0000"}]
            });
            if with_fade {
                node["sketchFade"] = json!({
                    "enabled": true, "radial": false,
                    "from": [0.0, 0.5], "to": [1.0, 0.5], "ellipse": 0.0,
                    "stops": [{"position": 0.0, "alpha": 1.0}, {"position": 1.0, "alpha": 1.0}]
                });
            }
            json!({
                "schemaVersion": 38, "id": "fade", "name": "fade",
                "pages": [{"id": "p", "name": "p", "children": ["r"], "background": "#ffffff"}],
                "nodes": { "r": node }
            })
        };
        let plain = render_doc(make(false), 48, 48, "analytic");
        let faded = render_doc(make(true), 48, 48, "analytic");
        let plain_edge = px(&plain, 48, 10, 20)[3];
        let faded_edge = px(&faded, 48, 10, 20)[3];
        assert!(
            plain_edge >= 120 && (faded_edge as i32 - plain_edge as i32).abs() <= 2,
            "SketchFade halved unrotated subpixel edge coverage: plain={plain_edge} faded={faded_edge}"
        );
    }
}

#[cfg(test)]
mod document_load_release_tests {
    use super::*;
    use serde_json::json;

    fn render(engine: &mut Engine, page: &str, profile: &str) -> Vec<u8> {
        let options: RenderOptions = serde_json::from_value(json!({
            "pageId": page, "width": 64, "height": 64,
            "view": { "x": 0.0, "y": 0.0, "zoom": 1.0 },
            "transparent": false, "grid": false, "rasterProfile": profile
        }))
        .unwrap();
        engine.render(&options).unwrap()
    }

    fn doc(id: &str, node: &str) -> String {
        json!({
            "schemaVersion": 21, "id": id, "name": id,
            "pages": [{ "id": "p", "name": "p", "children": [node], "background": "#ffffff" }],
            "nodes": {
                node: {
                    "id": node, "kind": "rectangle", "width": 20.0, "height": 12.0,
                    "transform": [1.0, 0.0, 0.0, 1.0, 4.0, 6.0],
                    "fills": [{ "kind": "solid", "color": "#336699" }]
                }
            }
        })
        .to_string()
    }

    #[test]
    fn document_json_id_ignores_nested_ids_and_reads_the_top_level_string() {
        let nested = r#"{"reviews":[{"id":"review"}],"design_system":{"id":"style"},"id":"top","pages":[]}"#;
        assert_eq!(document_json_id(nested), Some("top"));
        assert_eq!(
            document_json_id(r#" { "id" : "top" , "pages" : [ ] } "#),
            Some("top")
        );
        assert_eq!(document_json_id(r#"{"nodes":{}}"#), None);
        assert_eq!(document_json_id(r#"{"id":7}"#), None);
        assert_eq!(document_json_id("[]"), None);
    }

    #[test]
    fn rejected_document_switch_keeps_the_installed_scene_and_revision() {
        let mut engine = Engine::new();
        engine.load_document(&doc("original", "a-node")).unwrap();
        engine.tiled_renderer_mut().set_flags(crate::tiled_renderer::RenderFeatureFlags {
            single_threaded_content_rendering: true,
            worker_limit: Some(1),
            ..Default::default()
        });
        let first = render(&mut engine, "p", "analytic");
        let revision = engine.content_revision();
        let mut broken: serde_json::Value = serde_json::from_str(&doc("new", "b-node")).unwrap();
        broken["pages"][0]["children"] = json!(["unknown-node"]);
        for value in [r#"{"id":"new","#, &broken.to_string()] {
            assert!(engine.load_document(value).is_err());
            assert_eq!(engine.doc.as_ref().unwrap().id, "original");
            assert_eq!(engine.content_revision(), revision);
            assert_eq!(engine.tiled_renderer().unwrap().flags().worker_limit, Some(1));
            assert_eq!(render(&mut engine, "p", "analytic"), first);
        }
        engine.load_document(&doc("replacement", "new-node")).unwrap();
        let tiles = engine.tiled_renderer().unwrap();
        assert_eq!(tiles.flags().worker_limit, Some(1));
        assert!(tiles.flags().single_threaded_content_rendering);
        assert_eq!(tiles.resident_tile_count(), 0);
    }

    #[test]
    fn loading_a_different_document_releases_previous_scene_caches_and_keeps_frames_identical() {
        let a = doc("doc-a", "a-node");
        let b = doc("doc-b", "b-node");
        let mut engine = Engine::new();
        engine.load_document(&a).unwrap();
        let frame_a = render(&mut engine, "p", "analytic");
        assert!(!engine.exact_viewports.is_empty());
        assert!(!engine.paths.is_empty());
        assert!(engine.render_index.is_some());

        // The same document id keeps the existing reusable state.
        engine.load_document(&a).unwrap();
        assert!(!engine.exact_viewports.is_empty());

        // A different top-level id releases the old scene's caches.
        engine.load_document(&b).unwrap();
        assert!(engine.exact_viewports.is_empty());
        assert!(engine.pan_tiles.is_empty());
        assert!(engine.tiled.is_none());
        assert!(engine.paths.is_empty());
        assert!(engine.pending_camera.is_none());
        assert!(engine.render_index.is_some());
        assert_eq!(engine.doc.as_ref().unwrap().id, "doc-b");
        let switched = render(&mut engine, "p", "analytic");

        let mut cold = Engine::new();
        cold.load_document(&b).unwrap();
        assert_eq!(switched, render(&mut cold, "p", "analytic"));
        let mut direct = Engine::new();
        direct.load_document(&a).unwrap();
        assert_eq!(frame_a, render(&mut direct, "p", "analytic"));
    }
}

#[cfg(test)]
mod page_layout_scope_tests {
    use super::*;
    use serde_json::json;

    fn sixty_page_document() -> serde_json::Value {
        let mut nodes = serde_json::Map::new();
        nodes.insert(
            "master".into(),
            json!({"id":"master","kind":"frame","width":90,"height":24,"component":{},
                "layout":{"mode":"horizontal","gap":4,"padding":[2,2,2,2]},
                "children":["master-mark","master-label"]}),
        );
        nodes.insert(
            "master-mark".into(),
            json!({"id":"master-mark","kind":"rectangle","width":12,"height":12,
                "fills":[{"kind":"solid","color":"#000000"}],
                "bindings":{"fills.0.color":"brand","width":"brandWidth"}}),
        );
        nodes.insert(
            "master-label".into(),
            json!({"id":"master-label","kind":"text","text":"Dependency master","fontSize":12,
                "width":80,"height":16}),
        );
        let mut pages = vec![
            json!({"id":"deps","name":"Dependencies","children":["master"],"background":"#ffffff"}),
            json!({"id":"p0","name":"Active","children":["active-root"],"background":"#ffffff"}),
        ];
        nodes.insert(
            "active-root".into(),
            json!({"id":"active-root","kind":"frame","width":200,"height":140,"children":["active-frame","active-instance"]}),
        );
        nodes.insert(
            "active-frame".into(),
            json!({"id":"active-frame","kind":"frame","width":120,"height":60,"transform":[1,0,0,1,8,8],
                "layout":{"mode":"vertical","gap":3,"padding":[3,3,3,3]},"children":["active-box","active-text"]}),
        );
        nodes.insert(
            "active-box".into(),
            json!({"id":"active-box","kind":"rectangle","width":30,"height":18,"transform":[1,0,0,1,77,77],
                "fills":[{"kind":"solid","color":"#000000"}],
                "bindings":{"fills.0.color":"brand","width":"activeWidth"}}),
        );
        nodes.insert(
            "active-text".into(),
            json!({"id":"active-text","kind":"text","text":"Active page label","fontSize":14,
                "width":90,"height":18,"sizing":{"width":"hug","height":"hug"},
                "textStyle":{"wrap":false,"align":"start","verticalAlign":"top"}}),
        );
        nodes.insert(
            "active-instance".into(),
            json!({"id":"active-instance","kind":"frame","width":90,"height":24,"transform":[1,0,0,1,8,90],
                "instance":{"componentId":"master"}}),
        );
        for p in 1..60 {
            let root = format!("p{p}-root");
            let instance = format!("p{p}-instance");
            let frame = format!("p{p}-frame");
            let child = format!("p{p}-child");
            let mut root_children = vec![instance.clone(), frame.clone()];
            for j in 0..270 {
                let bulk = format!("p{p}-bulk-{j}");
                nodes.insert(
                    bulk.clone(),
                    json!({"id":bulk.clone(),"kind":"rectangle","width":10,"height":10,
                        "transform":[1,0,0,1,999,999],
                        "fills":[{"kind":"solid","color":"#aa3344"}]}),
                );
                root_children.push(bulk);
            }
            nodes.insert(
                root.clone(),
                json!({"id":root.clone(),"kind":"frame","width":160,"height":120,
                    "children":root_children}),
            );
            nodes.insert(
                instance.clone(),
                json!({"id":instance.clone(),"kind":"frame","width":90,"height":24,
                    "transform":[1,0,0,1,4,4],"instance":{"componentId":"master"}}),
            );
            nodes.insert(
                frame.clone(),
                json!({"id":frame.clone(),"kind":"frame","width":120,"height":60,
                    "transform":[1,0,0,1,4,40],"children":[child.clone()],
                    "layout":{"mode":"vertical","gap":2,"padding":[2,2,2,2]}}),
            );
            nodes.insert(
                child.clone(),
                json!({"id":child.clone(),"kind":"rectangle","width":20,"height":10,
                    "transform":[1,0,0,1,999,999],
                    "fills":[{"kind":"solid","color":"#aa3344"}]}),
            );
            pages.push(json!({"id":format!("p{p}"),"name":format!("Page {p}"),
                "children":[root],"background":"#ffffff"}));
        }
        json!({"schemaVersion":16,"id":"sixty-page-scope","name":"Sixty page scope",
            "designSystem":{
                "collections":{"theme":{"name":"Theme","modes":["light","dark"],"defaultMode":"light"}},
                "variables":{
                    "brand":{"name":"Brand","collection":"theme","kind":"color",
                        "values":{"light":"#336699","dark":"#996633"}},
                    "brandWidth":{"name":"Brand width","collection":"theme","kind":"number",
                        "values":{"light":14,"dark":20}},
                    "activeWidth":{"name":"Active width","collection":"theme","kind":"number",
                        "values":{"light":30,"dark":38}}
                },
                "styles":{}
            },
            "pages":pages,"nodes":serde_json::Value::Object(nodes)})
    }

    fn options(page: &str) -> RenderOptions {
        serde_json::from_value(json!({
            "pageId": page, "width": 128, "height": 96,
            "view": {"x": 0.0, "y": 0.0, "zoom": 1.0},
            "transparent": false, "grid": false, "rasterProfile": "analytic"
        }))
        .unwrap()
    }

    #[test]
    fn first_paint_prepares_active_page_and_dependencies_without_resolving_unrelated_pages() {
        let document = sixty_page_document();
        let json = document.to_string();

        let font = include_bytes!("../tests/PublicSans-Regular.otf");
        let mut full = Engine::new();
        full.load_font(font).unwrap();
        full.load_document(&json).unwrap();
        let full_prepare = std::time::Instant::now();
        full.resolve_layout().unwrap();
        let full_prepare_ms = full_prepare.elapsed().as_secs_f64() * 1000.;
        let full_nodes = full.doc.as_ref().unwrap().nodes.len();

        let mut scoped = Engine::new();
        scoped.load_font(font).unwrap();
        scoped.load_document(&json).unwrap();
        let first = std::time::Instant::now();
        let actual = scoped.render(&options("p0")).unwrap();
        let scoped_ms = first.elapsed().as_secs_f64() * 1000.;
        println!(
            "PAGE_SCOPE_BENCH full_prepare_ms={full_prepare_ms:.2} scoped_first_ms={scoped_ms:.2}"
        );
        assert_eq!(actual, full.render(&options("p0")).unwrap());

        let doc = scoped.doc.as_ref().unwrap();
        assert_eq!(doc.pages.len(), 61, "all pages stay present");
        assert_eq!(
            doc.nodes["p1-child"].transform.0[4], 999.,
            "an unrelated page stayed authored instead of running layout"
        );
        assert!(
            doc.nodes["p1-instance"].children.is_empty(),
            "an unrelated page instance was not expanded"
        );
        assert!(
            doc.nodes.len() < full_nodes,
            "first paint must not materialize every page's instances"
        );
        assert!(
            scoped.source_doc.as_ref().is_some_and(|source| {
                source.nodes["p1-child"].transform.0[4] == 999.
            }),
            "authored document stays intact"
        );

        // Demanding a second page still resolves only that page and matches
        // the complete preparation byte-for-byte.
        let second = scoped.render(&options("p1")).unwrap();
        assert_eq!(second, full.render(&options("p1")).unwrap());
        let doc = scoped.doc.as_ref().unwrap();
        assert_eq!(doc.nodes["p2-child"].transform.0[4], 999.);
        assert!(!doc.nodes["p1-instance"].children.is_empty());
    }
}
