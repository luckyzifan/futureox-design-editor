//! A disposable SDR navigation image for the immutable source browser.
//! The caller hands over its display copy only after publishing the exact store.
use crate::{
    Engine,
    color::ColorSpace,
    fidelity::RasterProfile,
    renderer::RenderOptions,
    scene::{Document, Paint},
};
use base64::Engine as _;
use image::{ImageDecoder, ImageEncoder};
use foldhash::{HashMap, HashMapExt as _};
use std::{io::Cursor, sync::Arc};

#[cfg_attr(target_arch = "wasm32", allow(dead_code))]
pub struct NavigationImage {
    pub width: u32,
    pub height: u32,
    pub scale: f64,
    pub png: Vec<u8>,
}

fn image_lod(
    paint: &mut Paint,
    images: &mut HashMap<Arc<str>, Arc<str>>,
    side: u32,
) -> Result<(), String> {
    let Some(uri) = &mut paint.image else {
        return Ok(());
    };
    if let Some(image) = images.get(uri) {
        *uri = image.clone();
        return Ok(());
    }
    if images.len() >= 512 || uri.len() > 32 * 1024 * 1024 {
        return Err("Navigation image working set exceeded".into());
    }
    let (_, payload) = uri.split_once(',').ok_or("Invalid navigation image URI")?;
    let data = crate::data_uri::decode_base64_exact(payload).map_err(|e| e.to_string())?;
    let space = crate::image_color::png_space(&data)?;
    let mut reader = image::ImageReader::new(Cursor::new(data))
        .with_guessed_format()
        .map_err(|e| e.to_string())?;
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(8192);
    limits.max_image_height = Some(8192);
    limits.max_alloc = Some(80 * 1024 * 1024);
    reader.limits(limits);
    let mut decoder = reader.into_decoder().map_err(|e| e.to_string())?;
    let (w, h) = decoder.dimensions();
    if w.max(h) <= side {
        images.insert(uri.clone(), uri.clone());
        return Ok(());
    }
    if u64::from(w) * u64::from(h) > 16_777_216
        || !matches!(paint.fit.as_str(), "cover" | "contain" | "stretch" | "crop")
        || !matches!(space, None | Some(ColorSpace::Srgb))
        || crate::image_color::icc(&mut decoder)?.is_some()
        || !matches!(
            decoder.color_type(),
            image::ColorType::Rgb8
                | image::ColorType::Rgba8
                | image::ColorType::L8
                | image::ColorType::La8
        )
    {
        // Keep the original coordinates, bit depth and profiles for all
        // unsupported cases. The CPU renderer may decline this optional view.
        images.insert(uri.clone(), uri.clone());
        return Ok(());
    }
    let decoded = image::DynamicImage::from_decoder(decoder).map_err(|e| e.to_string())?;
    let small = decoded.thumbnail(side, side).into_rgba8();
    let mut encoded = Vec::new();
    image::codecs::png::PngEncoder::new(&mut encoded)
        .write_image(
            &small,
            small.width(),
            small.height(),
            image::ExtendedColorType::Rgba8,
        )
        .map_err(|e| e.to_string())?;
    let lod: Arc<str> = format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(encoded)
    )
    .into();
    images.insert(uri.clone(), lod.clone());
    *uri = lod;
    Ok(())
}

#[cfg(not(target_arch = "wasm32"))]
pub fn render(
    document: Document,
    page_id: String,
    bounds: [f64; 4],
    font: &[u8],
) -> Result<NavigationImage, String> {
    let mut engine = Engine::new();
    engine.load_font(font)?;
    render_fit(&mut engine, document, page_id, bounds, 256)
}

pub fn render_fit(
    engine: &mut Engine,
    document: Document,
    page_id: String,
    bounds: [f64; 4],
    side: u32,
) -> Result<NavigationImage, String> {
    if !(1..=384).contains(&side) {
        return Err("Invalid navigation image size".into());
    }
    let bound = side.max(256);
    render_bounded(engine, document, page_id, bounds, side, bound * bound, None)
}

/// A disposable multi-material viewport preview. Its world bounds and density
/// accompany the pixels. The original scene still supplies the precise frame.
#[cfg(not(target_arch = "wasm32"))]
pub fn render_overview_window(
    engine: &mut Engine,
    document: Document,
    page_id: String,
    bounds: [f64; 4],
) -> Result<NavigationImage, String> {
    render_bounded(
        engine,
        document,
        page_id,
        bounds,
        1024,
        262_144,
        Some(270_000),
    )
}

/// One of the visible artboards while the full source index is being verified.
#[cfg(not(target_arch = "wasm32"))]
pub fn render_opening_material(
    engine: &mut Engine,
    document: Document,
    page_id: String,
    bounds: [f64; 4],
) -> Result<NavigationImage, String> {
    render_bounded(
        engine,
        document,
        page_id,
        bounds,
        768,
        384 * 384,
        Some(270_000),
    )
}

fn render_bounded(
    engine: &mut Engine,
    mut document: Document,
    page_id: String,
    bounds: [f64; 4],
    side: u32,
    max_pixels: u32,
    max_png_bytes: Option<usize>,
) -> Result<NavigationImage, String> {
    if document
        .color_management
        .is_some_and(|c| c.document_space != ColorSpace::Srgb)
        || !bounds.iter().all(|v| v.is_finite())
        || bounds[2] <= 0.
        || bounds[3] <= 0.
    {
        return Err("Unavailable SDR navigation view".into());
    }
    let mut scale = (f64::from(side) / bounds[2].max(bounds[3])).min(1.);
    if max_png_bytes.is_some() {
        scale = scale.min((f64::from(max_pixels) / (bounds[2] * bounds[3])).sqrt());
    }
    if scale < 0.001 {
        return Err("Navigation density is outside the supported range".into());
    }
    let dimensions = |s: f64| {
        (
            (bounds[2] * s).ceil().clamp(1., f64::from(side)) as u32,
            (bounds[3] * s).ceil().clamp(1., f64::from(side)) as u32,
        )
    };
    let (mut width, mut height) = dimensions(scale);
    if width * height > max_pixels {
        scale *= 0.995;
        (width, height) = dimensions(scale);
    }
    if width * height > max_pixels {
        return Err("Navigation image working set exceeded".into());
    }
    let mut images = HashMap::new();
    for node in document.nodes.values_mut() {
        crate::render_cancellation::checkpoint()?;
        for paint in node
            .fills
            .iter_mut()
            .chain(node.strokes.iter_mut().map(|stroke| &mut stroke.paint))
        {
            image_lod(
                paint,
                &mut images,
                if max_png_bytes.is_some() {
                    width.max(height).clamp(256, 768)
                } else {
                    side.clamp(256, 384)
                },
            )?;
        }
    }
    drop(images);
    let managed = document.color_management.is_some();
    let options: RenderOptions=serde_json::from_value(serde_json::json!({
        "pageId":page_id,"width":width,"height":height,
        "view":{"x":-bounds[0]*scale,"y":-bounds[1]*scale,"zoom":scale},
        "grid":false,"transparent":false,"rasterProfile":if managed {RasterProfile::FigmaSubpixel}else{RasterProfile::Analytic}
    })).map_err(|e|e.to_string())?;
    #[cfg(not(target_arch = "wasm32"))]
    let mut rgba = crate::capacity::with_source_storage_scope(true, || {
        engine.load_source_document(document)?;
        crate::render_cancellation::checkpoint()?;
        engine.render(&options)
    })?;
    // The portable FIG preview has no native source authority. Keep the
    // normal editor admission, including its serialized-size check.
    #[cfg(target_arch = "wasm32")]
    let mut rgba = {
        let json = serde_json::to_string(&document).map_err(|e| e.to_string())?;
        drop(document);
        engine.load_document(&json)?;
        crate::render_cancellation::checkpoint()?;
        engine.render(&options)?
    };
    crate::render_cancellation::checkpoint()?;
    loop {
        let mut png = Vec::new();
        image::codecs::png::PngEncoder::new(&mut png)
            .write_image(&rgba, width, height, image::ExtendedColorType::Rgba8)
            .map_err(|e| e.to_string())?;
        if max_png_bytes.is_none_or(|limit| png.len() <= limit) {
            return Ok(NavigationImage {
                width,
                height,
                scale,
                png,
            });
        }
        crate::render_cancellation::checkpoint()?;
        let original =
            image::RgbaImage::from_raw(width, height, rgba).ok_or("Invalid navigation raster")?;
        scale *= 0.75;
        (width, height) = dimensions(scale);
        rgba = image::imageops::resize(
            &original,
            width,
            height,
            image::imageops::FilterType::Triangle,
        )
        .into_raw();
    }
}
