use super::Compositor;
use foldhash::{HashSet, HashSetExt};
use futureox_design_kernel::{
    blend::Pixel,
    gpu::{GpuNode, GpuPaint},
    math::Rect,
    paint::Images,
};
use std::{borrow::Cow, collections::hash_map::Entry};

/// Frame-local ID assigned only after exact URI equality. Persistent device
/// lookups still use the complete owner-qualified asset key.
#[derive(Clone, Hash, PartialEq, Eq)]
pub(super) struct Variant(pub(super) usize, pub(super) u32, pub(super) Option<String>);

impl Compositor<'_, '_, '_> {
    pub(super) fn configure_image_footprint(&self, u: &mut [f32; 256], n: &GpuNode, p: &GpuPaint) {
        // Precompute the image half-scale footprint affine texel axes in
        // binary64, then store signed Q24.40 fixed values split into four
        // 16-bit words per scalar in u(52)..u(55) (unused by image paints).
        if let Some(uri) = p.paint.image.as_deref()
            && let Some(&(_, dims)) = self.image_dims.get(uri)
        {
            let level = self.paint_level(n, p, dims);
            let image = futureox_design_kernel::image_mipmap::level_dimensions(dims, level);
            let image = [f64::from(image[0]), f64::from(image[1])];
            let size = n.size;
            let inverse = n.inverse.0;
            let reference = [f64::from(n.rect.x), f64::from(n.rect.y)];
            u[224] = n.rect.x as f32;
            u[225] = n.rect.y as f32;
            // Signal Q24.40 byte footprint via u(56).z (226) instead of u(62).w (251),
            // which WebGPU reserves for SCALAR_COVERAGE_UNIFORM.
            u[226] = f32::from(self.scene.color_management.is_none());
            let ratio = if p.paint.fit == "stretch" {
                None
            } else {
                let ratios = [size[0] / image[0], size[1] / image[1]];
                let ratio = if p.paint.fit == "contain" {
                    ratios[0].min(ratios[1])
                } else {
                    ratios[0].max(ratios[1])
                };
                Some(ratio)
            };
            let placement = ratio.map(|ratio| {
                (
                    ratio,
                    [
                        (size[0] - image[0] * ratio) / 2.,
                        (size[1] - image[1] * ratio) / 2.,
                    ],
                )
            });
            let fixed = |value: f64| -> i64 { (value * 1_099_511_627_776.0).round() as i64 };
            let put = |u: &mut [f32; 256], offset: usize, value: f64| {
                let bits = fixed(value) as u64;
                for chunk in 0..4 {
                    u[offset + chunk] = ((bits >> (chunk * 16)) & 0xffff) as f32;
                }
            };
            for axis in 0..2 {
                let (m, t) = if axis == 0 {
                    (inverse[0], inverse[4])
                } else {
                    (inverse[3], inverse[5])
                };
                let local = m * reference[axis] + t;
                let (a, b) = if let Some((ratio, inset)) = placement {
                    (m / ratio, (local - inset[axis]) / ratio)
                } else {
                    (
                        (m / size[axis]) * image[axis],
                        (local / size[axis]) * image[axis],
                    )
                };
                put(u, 208 + axis * 8, a);
                put(u, 212 + axis * 8, b);
            }
        }
    }
}

pub(super) fn prepare(
    c: &mut Compositor<'_, '_, '_>,
    decoder: &mut Images,
    atlas: bool,
) -> Result<(), String> {
    let scene = c.scene;
    decoder.set_color_settings(scene.color_management);
    // Collect the unique (asset, level) entries the scene samples, then
    // allocate residency once: float scenes may shelf-pack small levels into
    // zero-padded atlas pages (byte scenes keep standalone textures because
    // their inline-coordinate branches address textures directly). Each URI's
    // dimensions are resolved once per compose; plain level-zero keys borrow
    // from the scene until a texture is uploaded to device residency.
    let mut wanted = Vec::new();
    let mut seen = HashSet::new();
    for n in scene.nodes.values() {
        for p in n
            .fills
            .iter()
            .chain(n.strokes.iter().map(|s| &s.paint))
            .chain(n.shader_effects.iter().map(|fx| &fx.paint))
        {
            if p.kind != "image" {
                continue;
            }
            let uri = p.image.as_deref().ok_or("Missing image")?;
            let next = c.image_dims.len();
            let (asset, dims) = match c.image_dims.entry(uri) {
                Entry::Occupied(entry) => *entry.get(),
                Entry::Vacant(entry) => {
                    let base = decoder.image(uri)?;
                    *entry.insert((next, [base.rect.w, base.rect.h]))
                }
            };
            let level = c.paint_level(n, p, dims);
            let adjust = image_adjust_tag(p.adjust.as_ref());
            let key = Variant(asset, level, adjust);
            if seen.insert(key.clone()) {
                wanted.push((key, uri, p.adjust, dims));
            }
        }
    }
    drop(seen);
    let mut packable = Vec::new();
    for (key, uri, adjust, dims) in wanted {
        if atlas && scene.float_compositing {
            let dims = futureox_design_kernel::image_mipmap::level_dimensions(dims, key.1);
            if dims.iter().all(|&size| size <= ATLAS_MAX_IMAGE) {
                packable.push((key, uri, adjust));
                continue;
            }
        }
        // Device-resident images skip both the decode and the CPU→GPU upload
        // on every subsequent compose (IOSurface-style asset residency).
        let persistent = image_key(uri, key.1, key.2.as_deref());
        if let Some(resident) = c.frame.persistent_surface(&persistent) {
            c.images.insert(key, resident);
            continue;
        }
        let source = decoder.image_at_selected_level(uri, key.1)?;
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
        if scene.float_compositing {
            if let Some(bytes) = futureox_design_kernel::native_accel::pixel_le_bytes(pixels) {
                let out = c
                    .frame
                    .upload_persistent(&persistent, source.rect, bytes, true)?;
                c.images.insert(key, out);
            } else {
                let mut bytes = Vec::with_capacity(pixels.len() * 16);
                for pixel in pixels {
                    crate::device::extend_floats(&mut bytes, &pixel.0);
                }
                let out = c
                    .frame
                    .upload_persistent(&persistent, source.rect, &bytes, true)?;
                c.images.insert(key, out);
            }
        } else {
            let mut bytes = Vec::with_capacity(pixels.len() * 4);
            for pixel in pixels {
                bytes.extend(
                    pixel
                        .rgba8_quantized()
                        .0
                        .map(|c| (c * 255.).round_ties_even() as u8),
                );
            }
            let out = c
                .frame
                .upload_persistent(&persistent, source.rect, &bytes, false)?;
            c.images.insert(key, out);
        }
    }
    if atlas && scene.float_compositing {
        pack_atlas_pages(
            c,
            decoder,
            packable,
            scene.color_management.is_some_and(|s| !s.uses_encoded_p3()),
        )?;
    }
    Ok(())
}

/// Atlas pages carry a zero border per slot: an out-of-bounds neighbour fetch
/// reads zero either way, so packed output is byte-identical to standalone
/// textures. Float pages stay at 1024² (16 MiB of RGBA32F) to fit the frame
/// surface budget alongside the scene.
const ATLAS_SIDE: u32 = 1024;
const ATLAS_MAX_IMAGE: u32 = 512;
const ATLAS_PAD: u32 = 1;
/// Height-sorted Best-Fit multi-shelf packer for float atlas pages
/// (`TAOCP` bin-packing heuristic). Sorting images by descending height keeps
/// shelves tightly matched, minimizing page count and wasted vertical space.
/// Each page uploads only its tight bounding box `(used_w, used_h)` (including
/// the 1-px zero gutter around every slot, `ox >= 1, oy >= 1`) so small image
/// sets avoid uploading unused 16 MiB empty space, and one reusable staging
/// buffer serves every page.
fn pack_atlas_pages(
    c: &mut Compositor<'_, '_, '_>,
    decoder: &mut Images,
    keys: Vec<(
        Variant,
        &str,
        Option<futureox_design_kernel::image_adjust::ImageAdjust>,
    )>,
    linear: bool,
) -> Result<(), String> {
    if keys.is_empty() {
        return Ok(());
    }
    let mut sources = Vec::with_capacity(keys.len());
    for (key, uri, adjust) in keys {
        let source = decoder.image_at_selected_level(uri, key.1)?;
        sources.push((key, adjust, source));
    }
    // Sort placement order by descending height (ties by descending width, then
    // original index) without mutating `sources` indices.
    let mut order: Vec<usize> = (0..sources.len()).collect();
    order.sort_unstable_by(|&a, &b| {
        let sa = sources[a].2.rect;
        let sb = sources[b].2.rect;
        sb.h.cmp(&sa.h)
            .then_with(|| sb.w.cmp(&sa.w))
            .then_with(|| a.cmp(&b))
    });
    struct Shelf {
        y: u32,
        height: u32,
        used_x: u32,
    }
    struct Page {
        shelves: Vec<Shelf>,
        used_w: u32,
        used_h: u32,
        slots: Vec<(usize, [u32; 2])>,
    }
    let side = ATLAS_SIDE;
    let mut pages: Vec<Page> = Vec::new();
    for index in order {
        let rect = sources[index].2.rect;
        let slot_w = rect.w + ATLAS_PAD * 2;
        let slot_h = rect.h + ATLAS_PAD * 2;
        // Best-Fit: pick the existing shelf across all pages with minimal height
        // slack (`shelf.height >= slot_h && shelf.used_x + slot_w <= side`).
        let mut best_shelf: Option<(usize, usize, u32)> = None;
        for (pi, page) in pages.iter().enumerate() {
            for (si, shelf) in page.shelves.iter().enumerate() {
                if slot_h <= shelf.height && shelf.used_x + slot_w <= side {
                    let waste = shelf.height - slot_h;
                    if best_shelf.is_none_or(|(_, _, w)| waste < w) {
                        best_shelf = Some((pi, si, waste));
                    }
                }
            }
        }
        if let Some((pi, si, _)) = best_shelf {
            let page = &mut pages[pi];
            let shelf = &mut page.shelves[si];
            let x = shelf.used_x;
            let y = shelf.y;
            shelf.used_x += slot_w;
            page.used_w = page.used_w.max(shelf.used_x);
            page.slots.push((index, [x + ATLAS_PAD, y + ATLAS_PAD]));
            continue;
        }
        // Otherwise open a new shelf on the first page with remaining vertical room.
        let page_idx = pages
            .iter()
            .position(|p| p.used_h + slot_h <= side)
            .unwrap_or_else(|| {
                pages.push(Page {
                    shelves: Vec::new(),
                    used_w: 0,
                    used_h: 0,
                    slots: Vec::new(),
                });
                pages.len() - 1
            });
        let page = &mut pages[page_idx];
        let y = page.used_h;
        page.shelves.push(Shelf {
            y,
            height: slot_h,
            used_x: slot_w,
        });
        page.used_w = page.used_w.max(slot_w);
        page.used_h += slot_h;
        page.slots.push((index, [ATLAS_PAD, y + ATLAS_PAD]));
    }
    // Reuse one staging buffer across pages and upload only the tight `(used_w, used_h)`
    // texture bounds (every slot retains its full 1-px zero gutter on all 4 sides).
    let mut buffer = Vec::<f32>::new();
    for page in pages {
        let page_w = page.used_w.min(side).max(1);
        let page_h = page.used_h.min(side).max(1);
        let needed = (page_w as usize) * (page_h as usize) * 4;
        buffer.clear();
        buffer.resize(needed, 0.0);
        for &(index, [x, y]) in &page.slots {
            let (_, adjust, source) = &sources[index];
            let baked = adjust
                .filter(|a| !a.is_identity())
                .map(|a| adjusted_image_pixels(source, &a, linear));
            let pixels: &[Pixel] = baked.as_deref().unwrap_or(source.pixels.as_slice());
            for (row, data) in pixels.chunks_exact(source.rect.w as usize).enumerate() {
                let dst = ((y as usize + row) * page_w as usize + x as usize) * 4;
                let values = futureox_design_kernel::native_accel::pixels_as_f32(data);
                buffer[dst..dst + values.len()].copy_from_slice(values);
            }
        }
        let surface = c
            .frame
            .upload_linear(Rect::new(0, 0, page_w, page_h), &buffer)?;
        for (index, [x, y]) in page.slots {
            let key = &sources[index].0;
            c.images.insert(key.clone(), surface);
            c.image_slots.insert(key.clone(), [x as i32, y as i32]);
        }
    }
    Ok(())
}
/// Level-qualified texture key; level 0 with no adjustment keeps the plain URI
/// so existing lookups stay stable when mips and image adjustments are absent.
pub(super) fn image_key<'a>(uri: &'a str, level: u32, adjust: Option<&str>) -> Cow<'a, str> {
    match (level, adjust) {
        (0, None) => Cow::Borrowed(uri),
        (_, None) => Cow::Owned(format!("{uri}#{level}")),
        (level, Some(adjust)) => Cow::Owned(format!("{uri}#{level}@{adjust}")),
    }
}
#[cfg(test)]
pub(super) fn image_key_parts(key: &str) -> (&str, u32) {
    let Some((uri, tail)) = key.split_once('#') else {
        return (key, 0);
    };
    let (level, _) = tail.split_once('@').unwrap_or((tail, ""));
    (uri, level.parse().unwrap_or(0))
}
/// Stable cache tag for an authored image adjustment. Identity and absent both
/// share the unadjusted texture.
pub(super) fn image_adjust_tag(
    adjust: Option<&futureox_design_kernel::image_adjust::ImageAdjust>,
) -> Option<String> {
    let adjust = adjust.filter(|a| !a.is_identity())?;
    serde_json::to_string(adjust).ok()
}
/// Bake image adjustments into the decoded, premultiplied storage domain.
/// `linear` selects the managed working-space core; encoded sRGB (including
/// Display P3 without colour management) uses the sRGB bookends, matching the
/// CPU sampler and the hosted texture bake.
pub(super) fn adjusted_image_pixels(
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
