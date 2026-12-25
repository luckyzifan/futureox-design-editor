//! Classic single- and multi-page TIFF inspection and lossless page extraction.

use base64::Engine;
use image::ImageDecoder;

use crate::blend::Pixel;

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TiffPageSummary {
    pub index: usize,
    pub width: u32,
    pub height: u32,
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtractedTiffPage {
    pub index: usize,
    pub width: u32,
    pub height: u32,
    pub data: String,
}

fn decode_tiff_data_uri_bytes(data: &str) -> Result<Vec<u8>, String> {
    if data.len() > crate::capacity::document_byte_limit() {
        return Err("TIFF data exceeds the available document working set".into());
    }
    let b64 = data
        .strip_prefix("data:image/tiff;base64,")
        .or_else(|| data.strip_prefix("data:image/x-tiff;base64,"))
        .ok_or("Expected a TIFF data URI")?;
    crate::data_uri::decode_base64_exact(b64).map_err(|_| "Invalid TIFF base64 data".into())
}

/// Inspect classic TIFF page dimensions without decoding pixels.
pub fn inspect_tiff_data_uri(data: &str) -> Result<Vec<TiffPageSummary>, String> {
    let bytes = decode_tiff_data_uri_bytes(data)?;
    let pages = crate::raster_import::tiff_pages(&bytes)?;
    Ok(pages
        .into_iter()
        .map(|page| TiffPageSummary {
            index: page.index,
            width: page.width,
            height: page.height,
        })
        .collect())
}

/// Decode one selected page from a classic (single- or multi-page) TIFF and
/// encode it losslessly as a self-contained PNG data URI preserving orientation,
/// channel depth, and ICC color profile. 32-bit float pages keep their working
/// space samples in the lossless extended HDR PNG chunk instead of narrowing
/// into 16-bit PNG samples.
pub fn extract_tiff_page_data_uri(
    data: &str,
    page_index: usize,
    settings: Option<crate::color::ColorSettings>,
) -> Result<ExtractedTiffPage, String> {
    let bytes = decode_tiff_data_uri_bytes(data)?;
    let (single_page, header) =
        crate::raster_import::extract_tiff_single_page_bytes(&bytes, page_index)?;
    let mut reader = image::ImageReader::with_format(
        std::io::Cursor::new(single_page),
        image::ImageFormat::Tiff,
    );
    let mut limits = image::Limits::default();
    let max_dim = crate::capacity::fig_image_dimension_limit();
    limits.max_image_width = Some(max_dim);
    limits.max_image_height = Some(max_dim);
    limits.max_alloc = Some((320 * 1024 * 1024).min(crate::capacity::memory_budget_bytes()));
    reader.limits(limits);
    let mut decoder = reader
        .into_decoder()
        .map_err(|e| format!("TIFF decode failed: {e}"))?;
    let color_type = decoder.color_type();
    let (raw_w, raw_h) = decoder.dimensions();
    super::admit_image_pixels(raw_w, raw_h, settings, 0)?;
    let high_precision = matches!(
        color_type,
        image::ColorType::L16
            | image::ColorType::La16
            | image::ColorType::Rgb16
            | image::ColorType::Rgba16
            | image::ColorType::Rgb32F
            | image::ColorType::Rgba32F
    );
    let float_precision = matches!(
        color_type,
        image::ColorType::Rgb32F | image::ColorType::Rgba32F
    );
    if settings.is_none() && high_precision {
        return Err(
            "High-precision bitmap requires a color-managed document; source bytes retained".into(),
        );
    }
    let profile = crate::image_color::icc(&mut decoder)?;
    let mut decoded = image::DynamicImage::from_decoder(decoder)
        .map_err(|e| format!("TIFF decode failed: {e}"))?;
    decoded.apply_orientation(header.orientation);
    let width = decoded.width();
    let height = decoded.height();
    let png_bytes = if float_precision {
        let settings = settings.ok_or_else(|| {
            "High-precision bitmap requires a color-managed document; source bytes retained"
                .to_string()
        })?;
        let mut image = decoded.into_rgba32f();
        crate::image_color::to_working(&mut image, settings, None, profile.as_deref())?;
        let pixels: Vec<Pixel> = image
            .pixels()
            .map(|p| Pixel::rgba(p[0], p[1], p[2], p[3]))
            .collect();
        let fallback = crate::export::encode_color_png(
            width,
            height,
            &pixels,
            settings,
            crate::color::ColorOutput {
                space: crate::color::ColorSpace::Pq,
                tone_map: crate::color::ToneMap::Clip,
            },
        )?;
        let chunk =
            crate::mesh_gradient::encode_extended_hdr_chunk(width, height, &pixels, settings);
        crate::mesh_gradient::insert_png_chunk_before_iend(
            &fallback,
            crate::mesh_gradient::EXTENDED_HDR_CHUNK_TYPE,
            &chunk,
        )?
    } else {
        let mut png_bytes = Vec::new();
        let mut info = png::Info::with_size(width, height);
        info.color_type = png::ColorType::Rgba;
        if high_precision {
            info.bit_depth = png::BitDepth::Sixteen;
        } else {
            info.bit_depth = png::BitDepth::Eight;
        }
        if let Some(icc) = profile {
            info.icc_profile = Some(std::borrow::Cow::Owned(icc));
        } else if !high_precision {
            info.srgb = Some(png::SrgbRenderingIntent::Perceptual);
        }
        let encoder = png::Encoder::with_info(&mut png_bytes, info)
            .map_err(|e| format!("PNG encode failed: {e}"))?;
        let mut writer = encoder
            .write_header()
            .map_err(|e| format!("PNG encode failed: {e}"))?;
        if high_precision {
            let rgba16 = decoded.into_rgba16();
            let mut raw = Vec::with_capacity(rgba16.as_raw().len() * 2);
            for sample in rgba16.as_raw() {
                raw.extend_from_slice(&sample.to_be_bytes());
            }
            writer
                .write_image_data(&raw)
                .map_err(|e| format!("PNG encode failed: {e}"))?;
        } else {
            let rgba8 = decoded.into_rgba8();
            writer
                .write_image_data(rgba8.as_raw())
                .map_err(|e| format!("PNG encode failed: {e}"))?;
        }
        drop(writer);
        png_bytes
    };
    let encoded_uri = format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&png_bytes)
    );
    if encoded_uri.len() > crate::scene::embedded_image_uri_limit(&encoded_uri) {
        return Err("Extracted TIFF page exceeds 12 MB encoded limit".into());
    }
    Ok(ExtractedTiffPage {
        index: page_index,
        width,
        height,
        data: encoded_uri,
    })
}
