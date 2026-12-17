use super::*;
use crate::{
    blend::Surface,
    math::{Point, Rect},
    paint::{Images, Sampler},
};

const MAX_APPEARANCE_LAYERS: usize = 1024;
const MAX_BAKED_PIXELS: u64 = 16_777_216;

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SketchImageAppearanceDiagnostic {
    pub layer_id: String,
    pub layer_name: String,
    pub paint_id: String,
    pub size: [u32; 2],
}

fn integer_size(node: &Node) -> Option<[u32; 2]> {
    let mut size = [0; 2];
    for (output, value) in size.iter_mut().zip([node.width, node.height]) {
        if !value.is_finite() || value <= 0. || value > 8192. || value.fract() != 0. {
            return None;
        }
        *output = value as u32;
    }
    (u64::from(size[0]) * u64::from(size[1]) <= MAX_BAKED_PIXELS).then_some(size)
}

fn simple_adjusted_image(doc: &Document, node: &Node, paint: &Paint) -> Option<[u32; 2]> {
    let adjust = paint
        .adjust
        .as_ref()
        .filter(|adjust| !adjust.is_identity())?;
    if doc.color_management.is_some()
        || doc.declared_encoded_srgb()
        || adjust.detail != 0.
        || adjust.vignette != 0.
        || adjust.brightness != 0.
        || node.kind != "rectangle"
        || !node.visible
        || node.opacity != 1.
        || node.blend != "normal"
        || !node.children.is_empty()
        || !node.strokes.is_empty()
        || !node.effects.is_empty()
        || node.fills.len() != 1
        // A real mask is rejected by `node.mask` alone. `mask_type` only
        // describes how an enabled mask composites, and a FIG import leaves an
        // inert `alpha` default on ordinary layers; refusing on it alone
        // blocked the explicit preserve-appearance path for every adjusted
        // rectangle that was never a mask.
        || node.mask
        || node.paint_projection.is_some()
        || node.transform.0[..4] != [1., 0., 0., 1.]
        || !paint.visible
        || paint.kind != "image"
        || paint.opacity != 1.
        || paint.blend != "normal"
        || paint
            .transform
            .is_some_and(|transform| transform != Transform::default())
        || paint.tile.as_ref().is_some_and(|tile| tile.is_active())
        || !paint
            .image
            .as_deref()
            .is_some_and(|uri| uri.starts_with("data:image/"))
    {
        return None;
    }
    integer_size(node)
}

fn bake_image(node: &Node, paint: &Paint, size: [u32; 2], images: &mut Images) -> Result<String> {
    let [width, height] = size;
    let rect = Rect::new(0, 0, width, height);
    let sampler = Sampler::new(paint, node, Transform::default(), rect, images)
        .map_err(Error::Unsupported)?;
    let mut surface = Surface::new(rect).map_err(Error::Unsupported)?;
    for y in 0..height {
        for x in 0..width {
            let index = surface.rect.index(x as i32, y as i32).ok_or_else(|| {
                Error::Unsupported("Baked image coordinates exceed the output surface".into())
            })?;
            surface.pixels[index] = sampler.at(Point::new(f64::from(x) + 0.5, f64::from(y) + 0.5));
        }
    }
    if surface.pixels.iter().any(|pixel| pixel.0[3] != 1.) {
        return Err(Error::Unsupported(
            "Preserve Appearance requires an opaque sampled image fill; keep the editable FD document".into(),
        ));
    }
    let rgba = surface.rgba8(rect);
    let bytes = crate::export::encode_rgba(width, height, &rgba).map_err(Error::Unsupported)?;
    let uri = format!(
        "data:image/png;base64,{}",
        base64::Engine::encode(&base64::engine::general_purpose::STANDARD, bytes)
    );
    if uri.len() > crate::scene::embedded_image_uri_limit(&uri) {
        return Err(Error::Unsupported(
            "Baked image exceeds the embedded image limit; keep the editable FD document".into(),
        ));
    }
    Ok(uri)
}

fn reachable_nodes(doc: &Document) -> BTreeSet<&str> {
    let mut visited = BTreeSet::new();
    let mut pending: Vec<&str> = doc
        .pages
        .iter()
        .flat_map(|page| page.children.iter().map(String::as_str))
        .collect();
    while let Some(id) = pending.pop() {
        if !visited.insert(id) {
            continue;
        }
        if let Some(node) = doc.nodes.get(id) {
            pending.extend(node.children.iter().map(String::as_str));
        }
    }
    visited
}

/// Explicitly rasterize supported image adjustments into a Sketch-only copy.
/// Eligibility is an opaque unmanaged-SDR rectangle with one local image fill
/// and no image transform. Every other guard stays on the default export path.
pub fn export_sketch_preserve_image_appearance(
    doc: &Document,
) -> Result<(Vec<u8>, Vec<SketchImageAppearanceDiagnostic>)> {
    let reachable = reachable_nodes(doc);
    let mut projected = doc.clone();
    let mut images = Images::default();
    images.set_color_settings(doc.color_management);
    images.set_encoded_srgb(doc.declared_encoded_srgb());
    let mut diagnostics = Vec::new();
    let mut baked_pixels = 0_u64;
    for node in projected
        .nodes
        .values_mut()
        .filter(|node| reachable.contains(node.id.as_str()))
    {
        let eligible: Vec<(usize, [u32; 2])> = node
            .fills
            .iter()
            .enumerate()
            .filter_map(|(index, paint)| {
                simple_adjusted_image(doc, node, paint).map(|size| (index, size))
            })
            .collect();
        if eligible.is_empty() {
            continue;
        }
        // Only a node that actually bakes needs the immutable snapshot the
        // sampler and the diagnostics read while its paint is rewritten.
        let sampled_node = node.clone();
        for (index, size) in eligible {
            let paint = &mut node.fills[index];
            if diagnostics.len() >= MAX_APPEARANCE_LAYERS {
                return Err(Error::Unsupported(
                    "Preserve Appearance exceeds the 1024-layer diagnostic limit".into(),
                ));
            }
            let pixels = u64::from(size[0]) * u64::from(size[1]);
            baked_pixels = baked_pixels
                .checked_add(pixels)
                .filter(|total| *total <= MAX_BAKED_PIXELS)
                .ok_or_else(|| {
                    Error::Unsupported(
                        "Preserve Appearance exceeds the baked-pixel working limit".into(),
                    )
                })?;
            let uri = bake_image(&sampled_node, paint, size, &mut images)?;
            diagnostics.push(SketchImageAppearanceDiagnostic {
                layer_id: sampled_node.id.clone(),
                layer_name: sampled_node.name.clone(),
                paint_id: paint.id.clone(),
                size,
            });
            paint.image = Some(uri.into());
            paint.adjust = None;
            paint.fit = "stretch".into();
        }
    }
    let bytes = export_sketch(&projected)?;
    Ok((bytes, diagnostics))
}
