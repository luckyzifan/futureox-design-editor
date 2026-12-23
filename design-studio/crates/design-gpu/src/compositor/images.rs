use super::Compositor;
use foldhash::{HashSet, HashSetExt};
use futureox_design_kernel::{blend::Pixel, math::Rect, paint::Images};
use std::{borrow::Cow, collections::hash_map::Entry};

/// Frame-local ID assigned only after exact URI equality. Persistent device
/// lookups still use the complete owner-qualified asset key.
#[derive(Clone, Hash, PartialEq, Eq)]
pub(super) struct Variant(pub(super) usize, pub(super) u32, pub(super) Option<String>);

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
        for p in n.fills.iter().chain(n.strokes.iter().map(|s| &s.paint)) {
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
/// Shelf-pack the given float entries into stitched pages. Pages upload once
/// and every slot records its page origin for placed grid compilation.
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
    let mut sources = Vec::with_capacity(keys.len());
    for (key, uri, adjust) in keys {
        let source = decoder.image_at_selected_level(uri, key.1)?;
        sources.push((key, adjust, source));
    }
    struct Page {
        x: u32,
        y: u32,
        row_height: u32,
        slots: Vec<(usize, [u32; 2])>,
    }
    let side = ATLAS_SIDE;
    let fits = |page: &Page, slot_w: u32, slot_h: u32| {
        (page.x + slot_w <= side && page.y + page.row_height.max(slot_h) <= side)
            || (page.y + page.row_height + slot_h <= side)
    };
    let mut pages = Vec::new();
    for (index, (_, _, source)) in sources.iter().enumerate() {
        let slot_w = source.rect.w + ATLAS_PAD * 2;
        let slot_h = source.rect.h + ATLAS_PAD * 2;
        let available = pages.iter().rposition(|p| fits(p, slot_w, slot_h));
        let page = match available {
            Some(i) => &mut pages[i],
            None => {
                pages.push(Page {
                    x: 0,
                    y: 0,
                    row_height: 0,
                    slots: Vec::new(),
                });
                pages.last_mut().expect("just pushed")
            }
        };
        if page.x + slot_w > side {
            page.y += page.row_height;
            page.x = 0;
            page.row_height = 0;
        }
        page.slots
            .push((index, [page.x + ATLAS_PAD, page.y + ATLAS_PAD]));
        page.x += slot_w;
        page.row_height = page.row_height.max(slot_h);
    }
    // Preserve shelf placement and source pins but stage only one 16 MiB page.
    for page in pages {
        let mut buffer = vec![0.; (side * side * 4) as usize];
        for &(index, [x, y]) in &page.slots {
            let (_, adjust, source) = &sources[index];
            let baked = adjust
                .filter(|a| !a.is_identity())
                .map(|a| adjusted_image_pixels(source, &a, linear));
            let pixels: &[Pixel] = baked.as_deref().unwrap_or(source.pixels.as_slice());
            for (row, data) in pixels.chunks_exact(source.rect.w as usize).enumerate() {
                let dst = ((y as usize + row) * side as usize + x as usize) * 4;
                let values = futureox_design_kernel::native_accel::pixels_as_f32(data);
                buffer[dst..dst + values.len()].copy_from_slice(values);
            }
        }
        let surface = c
            .frame
            .upload_linear(Rect::new(0, 0, side, side), &buffer)?;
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
