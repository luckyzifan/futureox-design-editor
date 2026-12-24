//! Raster & JPEG header decoding helpers for PDF image XObjects.
use crate::color::ColorSettings;

/// PDF pages admit 14400 pt on each side; embedded frame fallbacks may be that
/// tall even at 1x. The 128 MiB allocation guard still bounds decoded pixels.
const MAX_PDF_IMAGE_SIDE: u32 = 14400;

/// Untagged samples stay byte-for-byte and are declared sRGB. Explicit Display
/// P3 PNGs preserve their P3 primaries & code values with a Display P3 ICCBased
/// color space instead of being squashed to sRGB; other cICP/ICC inputs convert
/// to sRGB before tagging.
pub(super) fn decode_image_for_pdf(bytes: &[u8]) -> Result<(image::RgbaImage, bool), String> {
    let container = crate::raster_import::inspect_container(bytes)?;
    if container.heic {
        let heic = crate::heic_decode::decode_ipcm(bytes)?;
        let rgba_img = image::RgbaImage::from_raw(heic.width, heic.height, heic.rgba)
            .ok_or("HEIC decoded dimensions mismatch")?;
        if heic.icc.is_none() {
            return Ok((rgba_img, false));
        }
        let mut image = image::DynamicImage::ImageRgba8(rgba_img).into_rgba32f();
        crate::image_color::to_sdr(&mut image, None, heic.icc.as_deref())?;
        let mut out = image::RgbaImage::new(image.width(), image.height());
        for (dst, src) in out.pixels_mut().zip(image.pixels()) {
            for channel in 0..4 {
                let value = f64::from(if channel == 3 {
                    src[channel]
                } else {
                    src[channel].clamp(0., 1.)
                });
                dst[channel] = (value * 255. + 0.5).clamp(0., 255.) as u8;
            }
        }
        return Ok((out, false));
    }
    let space = crate::image_color::png_space(bytes)?;
    if space.is_none()
        && let Some(linear) = crate::image_color::decode_cmyk_icc_jpeg(
            bytes,
            ColorSettings::default(),
            MAX_PDF_IMAGE_SIDE,
            MAX_PDF_IMAGE_SIDE,
            128 * 1024 * 1024,
            |_, _| Ok(()),
        )?
    {
        let settings = ColorSettings::default();
        let transform = settings.prepare_from_working(crate::color::ColorSpace::Srgb);
        let mut out = image::RgbaImage::new(linear.width(), linear.height());
        for (dst, src) in out.pixels_mut().zip(linear.pixels()) {
            let rgb = transform.apply([f64::from(src[0]), f64::from(src[1]), f64::from(src[2])]);
            for channel in 0..3 {
                dst[channel] = (rgb[channel].clamp(0., 1.) * 255.).round_ties_even() as u8;
            }
            dst[3] = (f64::from(src[3]).clamp(0., 1.) * 255.).round_ties_even() as u8;
        }
        return Ok((out, false));
    }
    let mut reader = image::ImageReader::new(std::io::Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|e| crate::raster_import::decode_failure(&container, e))?;
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(MAX_PDF_IMAGE_SIDE);
    limits.max_image_height = Some(MAX_PDF_IMAGE_SIDE);
    limits.max_alloc = Some(128 * 1024 * 1024);
    reader.limits(limits);
    let mut decoder = reader
        .into_decoder()
        .map_err(|e| crate::raster_import::decode_failure(&container, e))?;
    let profile = if space.is_none() {
        crate::image_color::icc(&mut decoder)?
    } else {
        None
    };
    let orientation = if let Some(orientation) = container.tiff_orientation {
        orientation
    } else {
        crate::image_color::orientation(&mut decoder)?
    };
    let mut decoded = image::DynamicImage::from_decoder(decoder)
        .map_err(|e| crate::raster_import::decode_failure(&container, e))?;
    decoded.apply_orientation(orientation);
    if space == Some(crate::color::ColorSpace::DisplayP3) {
        return Ok((decoded.into_rgba8(), true));
    }
    let convert = match space {
        Some(crate::color::ColorSpace::Srgb) | None if profile.is_none() => false,
        None => true,
        Some(_) => true,
    };
    if !convert {
        return Ok((decoded.into_rgba8(), false));
    }
    let mut image = decoded.into_rgba32f();
    crate::image_color::to_sdr(&mut image, space, profile.as_deref())?;
    let mut out = image::RgbaImage::new(image.width(), image.height());
    for (dst, src) in out.pixels_mut().zip(image.pixels()) {
        for channel in 0..4 {
            let value = f64::from(if channel == 3 {
                src[channel]
            } else {
                src[channel].clamp(0., 1.)
            });
            dst[channel] = (value * 255.).round_ties_even() as u8;
        }
    }
    Ok((out, false))
}

pub(super) struct JpegHeaderInfo {
    pub(super) width: u32,
    pub(super) height: u32,
    pub(super) components: u8,
    pub(super) orientation: image::metadata::Orientation,
}

pub(super) fn jpeg_header_info(bytes: &[u8]) -> Result<JpegHeaderInfo, String> {
    use image::metadata::Orientation;
    let mut at = 2;
    let mut sof: Option<(u32, u32, u8)> = None;
    let mut orientation = Orientation::NoTransforms;
    while at + 4 <= bytes.len() {
        if bytes[at] != 0xFF {
            return Err("Malformed JPEG marker stream".into());
        }
        let marker = bytes[at + 1];
        if marker == 0xDA || marker == 0xD9 {
            break;
        }
        if (0xD0..=0xD7).contains(&marker) || marker == 0x01 {
            at += 2;
            continue;
        }
        if marker == 0xFF {
            at += 1;
            continue;
        }
        let length = u16::from_be_bytes([bytes[at + 2], bytes[at + 3]]) as usize;
        if length < 2 || at + 2 + length > bytes.len() {
            return Err("Truncated JPEG marker".into());
        }
        let payload = &bytes[at + 4..at + 2 + length];
        if marker == 0xE1 && payload.starts_with(b"Exif\0\0") {
            let parsed = crate::image_color::exif_orientation(payload)?;
            if parsed != Orientation::NoTransforms {
                orientation = parsed;
            }
        } else if sof.is_none()
            && (0xC0..=0xCF).contains(&marker)
            && !matches!(marker, 0xC4 | 0xC8 | 0xCC)
            && payload.len() >= 6
        {
            let height = u16::from_be_bytes([payload[1], payload[2]]);
            let width = u16::from_be_bytes([payload[3], payload[4]]);
            let components = payload[5];
            sof = Some((u32::from(width), u32::from(height), components));
        }
        at += 2 + length;
    }
    let (width, height, components) = sof.ok_or("JPEG SOF marker not found")?;
    Ok(JpegHeaderInfo {
        width,
        height,
        components,
        orientation,
    })
}
