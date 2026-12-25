use super::*;
use crate::{
    blend::Surface,
    color::{ColorOutput, ColorSettings, ToneMap},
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

fn appearance_refusal(reason: &str) -> Error {
    Error::SketchRefusal(SketchExportRefusal::PreserveAppearanceLimit {
        reason: reason.to_string(),
    })
}

fn integer_size(node: &Node) -> std::result::Result<[u32; 2], &'static str> {
    let mut size = [0; 2];
    for (output, value) in size.iter_mut().zip([node.width, node.height]) {
        if !value.is_finite() || value <= 0. || value > 8192. || value.fract() != 0. {
            return Err("layer size is outside the whole-pixel 8192 px bake range");
        }
        *output = value as u32;
    }
    (u64::from(size[0]) * u64::from(size[1]) <= MAX_BAKED_PIXELS)
        .then_some(size)
        .ok_or("layer exceeds the 16-megapixel baked-pixel budget")
}

fn requires_bake(paint: &Paint) -> bool {
    paint.kind == "image"
        && (paint.adjust.is_some_and(|adjust| !adjust.is_identity())
            || paint
                .transform
                .is_some_and(|transform| transform != Transform::default()))
}

fn bake_image(
    node: &Node,
    paint: &Paint,
    size: [u32; 2],
    images: &mut Images,
    settings: Option<ColorSettings>,
) -> Result<String> {
    let [width, height] = size;
    let rect = Rect::new(0, 0, width, height);
    // Paint opacity and blend stay on the exported fill so Sketch applies them
    // once; the baked texture itself must keep the fill color opaque.
    let mut sample_paint = paint.clone();
    sample_paint.opacity = 1.;
    let mut sampler = Sampler::new(&sample_paint, node, Transform::default(), rect, images)
        .map_err(|reason| {
            appearance_refusal(&format!("image fill cannot be sampled ({reason})"))
        })?;
    // The analytic renderer samples with its floating-point bilinear path
    // (`!compatible`); match it so baked pixels agree exactly on crops and
    // rotations instead of drifting by a few f32 rounding cases.
    sampler
        .prepare_sampled(&sample_paint, rect, true)
        .map_err(|reason| {
            appearance_refusal(&format!("image fill cannot be sampled ({reason})"))
        })?;
    let mut surface = Surface::new(rect).map_err(|reason| {
        appearance_refusal(&format!(
            "image fill surface cannot be allocated ({reason})"
        ))
    })?;
    for y in 0..height {
        for x in 0..width {
            let index = surface.rect.index(x as i32, y as i32).ok_or_else(|| {
                appearance_refusal("baked image coordinates exceed the output surface")
            })?;
            surface.pixels[index] = sampler.at(Point::new(f64::from(x) + 0.5, f64::from(y) + 0.5));
        }
    }
    // A resampled opaque source can sum its bilinear weights to a value one
    // f32 ulp below 1; keep a small tolerance while still rejecting genuinely
    // translucent source images.
    if surface.pixels.iter().any(|pixel| pixel.0[3] < 1. - 1e-4) {
        return Err(appearance_refusal(
            "requires an opaque sampled image fill; keep the editable FD document",
        ));
    }
    let encoded = match settings {
        Some(settings) => {
            let output = ColorOutput {
                space: settings.document_space,
                tone_map: ToneMap::Clip,
            };
            // Keep managed working-space precision through the baked PNG so a
            // P3/linear document does not lose a colour code to an extra 8-bit
            // quantisation before the reopened render.
            crate::export::encode_color_png_with_density(
                width,
                height,
                &surface.pixels,
                settings,
                output,
                None,
                16,
            )
        }
        None => {
            let rgba = surface.rgba8(rect);
            crate::export::encode_rgba(width, height, &rgba)
        }
    }
    .map_err(|reason| appearance_refusal(&format!("baked PNG cannot be encoded ({reason})")))?;
    let uri = format!(
        "data:image/png;base64,{}",
        base64::Engine::encode(&base64::engine::general_purpose::STANDARD, encoded)
    );
    if uri.len() > crate::scene::embedded_image_uri_limit(&uri) {
        return Err(appearance_refusal(
            "baked image exceeds the embedded image limit; keep the editable FD document",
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

/// Explicitly rasterize image adjustments, crops and transforms into a
/// Sketch-only copy. Each affected image fill is baked at the layer's integer
/// size in the document's working/source profile; strokes, shadows, effects,
/// layer transforms and remaining paints stay editable. Unsupported
/// combinations fail with a terminal Preserve Appearance refusal instead of
/// returning the default image refusal and offering this same action again.
pub fn export_sketch_preserve_image_appearance(
    doc: &Document,
) -> Result<(Vec<u8>, Vec<SketchImageAppearanceDiagnostic>)> {
    let (bytes, diagnostics, _) =
        export_sketch_preserve_image_appearance_report(doc, SketchExportOptions::default())?;
    Ok((bytes, diagnostics))
}

/// Appearance-preserving Sketch export that retains host-selected export
/// options (such as mesh gradient raster resolution) and returns the encoder's
/// bounded lossy notices alongside per-layer bake diagnostics (#5842).
pub fn export_sketch_preserve_image_appearance_report(
    doc: &Document,
    options: SketchExportOptions,
) -> Result<(Vec<u8>, Vec<SketchImageAppearanceDiagnostic>, Vec<String>)> {
    export_sketch_image_appearance_report(doc, options)
}

/// Explicitly opt in to font deduplication in addition to appearance baking.
pub fn export_sketch_image_appearance_compatible(
    doc: &Document,
    mut options: SketchExportOptions,
) -> Result<(Vec<u8>, Vec<SketchImageAppearanceDiagnostic>, Vec<String>)> {
    options.resolve_font_conflicts = true;
    export_sketch_image_appearance_report(doc, options)
}

fn export_sketch_image_appearance_report(
    doc: &Document,
    options: SketchExportOptions,
) -> Result<(Vec<u8>, Vec<SketchImageAppearanceDiagnostic>, Vec<String>)> {
    let reachable = reachable_nodes(doc);
    let mut projected = doc.clone();
    if projected.has_raster_assets() {
        projected
            .materialize_rasters()
            .map_err(|_| appearance_refusal("embedded raster assets cannot be resolved"))?;
    }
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
        let indices: Vec<usize> = node
            .fills
            .iter()
            .enumerate()
            .filter_map(|(index, paint)| requires_bake(paint).then_some(index))
            .collect();
        if indices.is_empty() {
            continue;
        }
        let has_visible_bake = node.visible
            && indices
                .iter()
                .any(|index| node.fills[*index].visible && node.fills[*index].opacity > 0.);
        if !has_visible_bake {
            // Hidden paints cannot affect appearance, but the default encoder
            // refuses image transform/adjust even when hidden. Drop those
            // source-only fields from the copy without spending bake budget.
            for index in indices {
                let paint = &mut node.fills[index];
                paint.adjust = None;
                paint.transform = None;
            }
            continue;
        }
        if node.mask {
            return Err(appearance_refusal(
                "image adjustments on mask layers are not baked",
            ));
        }
        if node.paint_projection.is_some() {
            return Err(appearance_refusal(
                "projected image adjustments are not baked",
            ));
        }
        let size = integer_size(node).map_err(appearance_refusal)?;
        // Only a node that actually bakes needs the immutable snapshot the
        // sampler and the diagnostics read while its paint is rewritten.
        let sampled_node = node.clone();
        for index in indices {
            let source_paint = node.fills[index].clone();
            if !source_paint.visible || source_paint.opacity <= 0. {
                let paint = &mut node.fills[index];
                paint.adjust = None;
                paint.transform = None;
                continue;
            }
            if !source_paint
                .image
                .as_deref()
                .is_some_and(|uri| uri.starts_with("data:image/"))
            {
                return Err(appearance_refusal(
                    "image paint has no inline bitmap source",
                ));
            }
            if diagnostics.len() >= MAX_APPEARANCE_LAYERS {
                return Err(appearance_refusal(
                    "exceeds the 1024-layer diagnostic limit",
                ));
            }
            let pixels = u64::from(size[0]) * u64::from(size[1]);
            baked_pixels = baked_pixels
                .checked_add(pixels)
                .filter(|total| *total <= MAX_BAKED_PIXELS)
                .ok_or_else(|| appearance_refusal("exceeds the baked-pixel working limit"))?;
            let uri = bake_image(
                &sampled_node,
                &source_paint,
                size,
                &mut images,
                doc.color_management,
            )?;
            diagnostics.push(SketchImageAppearanceDiagnostic {
                layer_id: sampled_node.id.clone(),
                layer_name: sampled_node.name.clone(),
                paint_id: source_paint.id.clone(),
                size,
            });
            let paint = &mut node.fills[index];
            paint.image = Some(uri.into());
            paint.adjust = None;
            paint.transform = None;
            paint.tile = None;
            paint.fit = "stretch".into();
        }
    }
    let encoded = export_sketch_report_with_options(&projected, options);
    let (bytes, notices) = encoded.map_err(|error| match error {
        Error::SketchRefusal(SketchExportRefusal::ImageTransformAdjust)
        | Error::SketchRefusal(SketchExportRefusal::ImageAppearanceProperty)
        | Error::SketchRefusal(SketchExportRefusal::ImageTransformReceipt) => appearance_refusal(
            "image adjustments in shared styles or component overrides are not baked",
        ),
        Error::SketchRefusal(SketchExportRefusal::EditedImageAppearance { reason }) => {
            appearance_refusal(&reason)
        }
        other => other,
    })?;
    Ok((bytes, diagnostics, notices))
}
