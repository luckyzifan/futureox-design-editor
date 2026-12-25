//! Bitmap profiles are decoded once in Rust for every rendering backend.
//! PNG cICP takes precedence over ICC per PNG 3. ICC transforms use moxcms;
//! unsupported source models fail rather than being mislabeled as sRGB.
use crate::blend::Pixel;
use crate::color::{ColorSettings, ColorSpace, ToWorkingTransform, srgb_encode};
use image::{ImageDecoder, Rgba32FImage};

pub fn png_space(bytes: &[u8]) -> Result<Option<ColorSpace>, String> {
    if !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Ok(None);
    }
    let mut decoder = png::Decoder::new(std::io::Cursor::new(bytes));
    decoder.set_limits(png::Limits {
        bytes: 8 * 1024 * 1024,
    });
    let reader = decoder
        .read_info()
        .map_err(|e| format!("PNG color metadata: {e}"))?;
    let Some(c) = reader.info().coding_independent_code_points else {
        return Ok(None);
    };
    if c.matrix_coefficients != 0 || !c.is_video_full_range_image {
        return Err("Only full-range RGB PNG cICP is supported".into());
    }
    let space = match (c.color_primaries, c.transfer_function) {
        (1, 13) => ColorSpace::Srgb,
        (1, 8) => ColorSpace::LinearSrgb,
        (12, 13) => ColorSpace::DisplayP3,
        (12, 8) => ColorSpace::LinearP3,
        (9, 14 | 15) => ColorSpace::Rec2020,
        (9, 8) => ColorSpace::LinearRec2020,
        (9, 16) => ColorSpace::Pq,
        (9, 18) => ColorSpace::Hlg,
        _ => {
            return Err(format!(
                "Unsupported PNG cICP primaries/transfer {}/{}",
                c.color_primaries, c.transfer_function
            ));
        }
    };
    Ok(Some(space))
}
pub fn icc(decoder: &mut impl ImageDecoder) -> Result<Option<Vec<u8>>, String> {
    let icc = decoder
        .icc_profile()
        .map_err(|e| format!("Image ICC metadata: {e}"))?;
    if icc.as_ref().is_some_and(|p| p.len() > 4 * 1024 * 1024) {
        return Err("ICC profile exceeds 4 MiB".into());
    }
    Ok(icc)
}
/// Validate the primary TIFF directory instead of image's permissive
/// `orientation()` fallback: invalid EXIF must not silently become identity.
/// Unrelated tags, their payloads and thumbnail/sub-IFDs remain opaque.
pub fn orientation(
    decoder: &mut impl ImageDecoder,
) -> Result<image::metadata::Orientation, String> {
    match decoder
        .exif_metadata()
        .map_err(|e| format!("Image EXIF metadata: {e}"))?
    {
        Some(bytes) => exif_orientation(&bytes),
        None => Ok(image::metadata::Orientation::NoTransforms),
    }
}
pub fn exif_orientation(bytes: &[u8]) -> Result<image::metadata::Orientation, String> {
    use image::metadata::Orientation;
    if bytes.len() > 4 * 1024 * 1024 {
        return Err("Image EXIF metadata exceeds 4 MiB".into());
    }
    let bytes = bytes.strip_prefix(b"Exif\0\0").unwrap_or(bytes);
    let endian = match bytes.get(..4) {
        Some(b"II\x2a\0") => futureox_design_foundation::bytes::Endian::Little,
        Some(b"MM\0\x2a") => futureox_design_foundation::bytes::Endian::Big,
        _ => return Err("Invalid EXIF TIFF header".into()),
    };
    let u16_at = |at: usize| -> Result<u16, String> {
        endian
            .u16(bytes, at)
            .ok_or_else(|| "Truncated EXIF directory".into())
    };
    let u32_at = |at: usize| -> Result<u32, String> {
        endian
            .u32(bytes, at)
            .ok_or_else(|| "Truncated EXIF directory".into())
    };
    let offset = u32_at(4)? as usize;
    // A null first-IFD pointer denotes no directory, hence no orientation.
    if offset == 0 {
        return Ok(Orientation::NoTransforms);
    }
    if offset < 8 || offset > bytes.len().saturating_sub(2) {
        return Err("Invalid EXIF primary directory offset".into());
    }
    let count = usize::from(u16_at(offset)?);
    // count is u16 and offset has been bounded above; no unbounded allocation,
    // recursion, or out-of-file entry access. The final four bytes are next IFD.
    let end = offset + 2 + count * 12 + 4;
    if end > bytes.len() {
        return Err("Truncated EXIF primary directory".into());
    }
    let mut orientation = None;
    for i in 0..count {
        let at = offset + 2 + i * 12;
        if u16_at(at)? != 0x0112 {
            continue;
        }
        use futureox_design_foundation::tiff;
        tiff::validate_orientation_type(u16_at(at + 2)?, u32_at(at + 4)?)
            .map_err(|e| e.message("EXIF"))?;
        tiff::record_orientation_value(u16_at(at + 8)?, &mut orientation)
            .map_err(|e| e.message("EXIF"))?;
    }
    Ok(orientation
        .and_then(Orientation::from_exif)
        .unwrap_or(Orientation::NoTransforms))
}

#[derive(Clone)]
enum IccTransform {
    Rgba(std::sync::Arc<moxcms::TransformF32Executor>),
    Gray(std::sync::Arc<moxcms::TransformF32Executor>),
}

/// Immutable source colour policy plus reusable per-row transform scratch.
/// One instance belongs to one decoder; no profile or global cache authority
/// is inferred from an image name or a document-controlled identifier.
pub struct WorkingTransform {
    settings: ColorSettings,
    space: ColorSpace,
    icc: Option<IccTransform>,
    row: Vec<f32>,
    gray_in: Vec<f32>,
}
#[cfg(any(test, feature = "test-support"))]
std::thread_local! { static ICC_PREPARATIONS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) }; }
#[cfg(any(test, feature = "test-support"))]
pub fn icc_preparations() -> usize {
    ICC_PREPARATIONS.with(std::cell::Cell::get)
}
fn prepare_icc(icc: &[u8]) -> Result<IccTransform, String> {
    #[cfg(any(test, feature = "test-support"))]
    ICC_PREPARATIONS.with(|n| n.set(n.get() + 1));
    use moxcms::{
        ColorProfile, DataColorSpace, Layout, ParsingOptions, ToneReprCurve, TransformOptions,
    };
    let mut source = ColorProfile::new_from_slice_with_options(
        icc,
        ParsingOptions {
            max_profile_size: 4 * 1024 * 1024,
            max_allowed_clut_size: 4 * 1024 * 1024,
            max_allowed_trc_size: 40000,
        },
    )
    .map_err(|e| format!("Invalid ICC profile: {e}"))?;
    let is_gray = match source.color_space {
        DataColorSpace::Rgb => false,
        DataColorSpace::Gray => true,
        _ => {
            return Err(
                "ICC source must be RGB or Gray; CMYK needs a matching decoder layout".into(),
            );
        }
    };
    if source.cicp.is_some_and(|c| {
        matches!(
            c.transfer_characteristics,
            moxcms::TransferCharacteristics::Smpte2084 | moxcms::TransferCharacteristics::Hlg
        )
    }) {
        return Err(
            "HDR ICC luminance normalization is not defined; import a cICP-tagged PQ/HLG PNG"
                .into(),
        );
    }
    // Guard pure-gamma source TRCs (`curv` count == 1 such as Generic RGB / Adobe RGB /
    // Generic Gray Gamma 2.2, or 1-parameter `para`) against `pxfm::f_powf(0.0, gamma) -> NaN`
    // on zero channels.
    let sanitize_pure_gamma = |trc: &mut Option<ToneReprCurve>| match trc {
        Some(ToneReprCurve::Lut(lut)) if lut.len() == 1 && lut[0] > 0 => {
            let gamma = (f64::from(i32::from(lut[0])) / 256.0) as f32;
            *trc = Some(ToneReprCurve::Parametric(vec![
                gamma,
                1.0,
                0.0,
                0.0,
                f32::MIN_POSITIVE,
            ]));
        }
        Some(ToneReprCurve::Parametric(params))
            if params.len() == 1 && params[0] > 0.0 && params[0].is_finite() =>
        {
            let gamma = params[0];
            *trc = Some(ToneReprCurve::Parametric(vec![
                gamma,
                1.0,
                0.0,
                0.0,
                f32::MIN_POSITIVE,
            ]));
        }
        _ => {}
    };
    sanitize_pure_gamma(&mut source.red_trc);
    sanitize_pure_gamma(&mut source.green_trc);
    sanitize_pure_gamma(&mut source.blue_trc);
    sanitize_pure_gamma(&mut source.gray_trc);
    let mut target = ColorProfile::new_srgb();
    // Empty ICC LUT curve (`curv` count == 0) is the ICC identity TRC
    // (`ToneCurveEvaluatorLinear` in moxcms), preserving negative extended
    // wide-gamut linear sRGB values without evaluating `powf(negative, 1.0) -> NaN`.
    let linear = Some(ToneReprCurve::Lut(Vec::new()));
    target.red_trc = linear.clone();
    target.green_trc = linear.clone();
    target.blue_trc = linear;
    target.cicp = None;
    let options = TransformOptions {
        prefer_fixed_point: false,
        allow_extended_range_rgb_xyz: true,
        ..Default::default()
    };
    if is_gray {
        let transform = source
            .create_transform_f32(Layout::Gray, &target, Layout::Rgb, options)
            .map_err(|e| format!("Unsupported ICC transform: {e}"))?;
        Ok(IccTransform::Gray(transform))
    } else {
        let transform = source
            .create_transform_f32(Layout::Rgba, &target, Layout::Rgba, options)
            .map_err(|e| format!("Unsupported ICC transform: {e}"))?;
        Ok(IccTransform::Rgba(transform))
    }
}
impl WorkingTransform {
    pub fn new(
        settings: ColorSettings,
        space: Option<ColorSpace>,
        icc: Option<&[u8]>,
    ) -> Result<Self, String> {
        let transform = if space.is_none() {
            icc.map(prepare_icc).transpose()?
        } else {
            None
        };
        Ok(Self {
            settings,
            space: space.unwrap_or(ColorSpace::Srgb),
            icc: transform,
            row: Vec::new(),
            gray_in: Vec::new(),
        })
    }
    pub fn apply(&mut self, image: &mut Rgba32FImage) -> Result<(), String> {
        let width = image.width() as usize;
        let height = image.height() as usize;
        let stride = width * 4;
        if width != 0 && height != 0 {
            let to_working = self.settings.prepare_to_working(self.space);
            let encoded_p3 = self.settings.uses_encoded_p3().then_some(to_working);
            let parallel = height >= 2
                && crate::scanline_parallel::worth(
                    u64::from(image.width()) * u64::from(image.height()),
                    image.height(),
                );
            let icc = self.icc.clone();
            if let Some(transform) = icc.as_ref() {
                if parallel {
                    let band_rows = height
                        .div_ceil(crate::scanline_parallel::workers().min(height))
                        .max(1);
                    let bands: Vec<&mut [f32]> =
                        image.as_mut().chunks_mut(band_rows * stride).collect();
                    let transform = transform;
                    crate::scanline_parallel::run_bands(bands, true, |_, band, _| {
                        let mut row = Vec::new();
                        let mut gray_in = Vec::new();
                        apply_icc_band(
                            band,
                            width,
                            stride,
                            transform,
                            encoded_p3,
                            &mut row,
                            &mut gray_in,
                        )
                    })?;
                } else {
                    apply_icc_band(
                        image.as_mut(),
                        width,
                        stride,
                        transform,
                        encoded_p3,
                        &mut self.row,
                        &mut self.gray_in,
                    )?;
                }
            } else if parallel {
                let band_rows = height
                    .div_ceil(crate::scanline_parallel::workers().min(height))
                    .max(1);
                let bands: Vec<&mut [f32]> =
                    image.as_mut().chunks_mut(band_rows * stride).collect();
                let to_working = &to_working;
                crate::scanline_parallel::run_bands(bands, true, |_, band, _| {
                    convert_working_band(band, to_working)
                })?;
            } else {
                convert_working_band(image.as_mut(), &to_working)?;
            }
            return Ok(());
        }
        if !all_within_f16_range(image.as_raw()) {
            return Err("Decoded image exceeds finite float16 color range".into());
        }
        Ok(())
    }
}

/// Branchless SWAR check proving every float is finite and `|v| <= 65504.0`
/// (`0x477f_e000`): both `|v| > 65504`, `Inf` (`0x7f80_0000`), and `NaN`
/// (`> 0x7f80_0000`) have `(bits & 0x7fff_ffff) > 0x477f_e000`.
#[inline(always)]
fn f32_exceeds_f16_range(v: f32) -> bool {
    (v.to_bits() & 0x7fff_ffff) > 0x477f_e000
}

#[inline]
fn all_within_f16_range(values: &[f32]) -> bool {
    let mut bad = false;
    let mut chunks = values.chunks_exact(4);
    for c in chunks.by_ref() {
        bad |= f32_exceeds_f16_range(c[0])
            | f32_exceeds_f16_range(c[1])
            | f32_exceeds_f16_range(c[2])
            | f32_exceeds_f16_range(c[3]);
    }
    for &v in chunks.remainder() {
        bad |= f32_exceeds_f16_range(v);
    }
    !bad
}

#[inline]
fn convert_working_band(band: &mut [f32], to_working: &ToWorkingTransform) -> Result<(), String> {
    let mut bad = false;
    for p in band.chunks_exact_mut(4) {
        let rgb = to_working.apply([f64::from(p[0]), f64::from(p[1]), f64::from(p[2])]);
        let r = rgb[0] as f32;
        let g = rgb[1] as f32;
        let b = rgb[2] as f32;
        p[0] = r;
        p[1] = g;
        p[2] = b;
        bad |= f32_exceeds_f16_range(r)
            | f32_exceeds_f16_range(g)
            | f32_exceeds_f16_range(b)
            | f32_exceeds_f16_range(p[3]);
    }
    if bad {
        return Err("Decoded image exceeds finite float16 color range".into());
    }
    Ok(())
}

#[inline]
fn apply_encoded_p3(pixels: &mut [f32], to_working: &ToWorkingTransform) {
    for p in pixels.chunks_exact_mut(4) {
        let rgb = to_working.apply_linear_srgb([f64::from(p[0]), f64::from(p[1]), f64::from(p[2])]);
        p[0] = rgb[0] as f32;
        p[1] = rgb[1] as f32;
        p[2] = rgb[2] as f32;
    }
}

fn apply_icc_band(
    band: &mut [f32],
    width: usize,
    stride: usize,
    transform: &IccTransform,
    encoded_p3: Option<ToWorkingTransform>,
    row: &mut Vec<f32>,
    gray_in: &mut Vec<f32>,
) -> Result<(), String> {
    let mut bad = false;
    match transform {
        IccTransform::Rgba(transform) => {
            row.resize(stride, 0.);
            for pixels in band.chunks_exact_mut(stride) {
                transform
                    .transform(pixels, row)
                    .map_err(|e| e.to_string())?;
                pixels.copy_from_slice(row);
                if let Some(to_working) = &encoded_p3 {
                    apply_encoded_p3(pixels, to_working);
                }
                bad |= !all_within_f16_range(pixels);
            }
        }
        IccTransform::Gray(transform) => {
            gray_in.resize(width, 0.);
            row.resize(width * 3, 0.);
            for pixels in band.chunks_exact_mut(stride) {
                for x in 0..width {
                    gray_in[x] = pixels[x * 4];
                }
                transform
                    .transform(gray_in, row)
                    .map_err(|e| e.to_string())?;
                for x in 0..width {
                    pixels[x * 4..x * 4 + 3].copy_from_slice(&row[x * 3..x * 3 + 3]);
                }
                if let Some(to_working) = &encoded_p3 {
                    apply_encoded_p3(pixels, to_working);
                }
                bad |= !all_within_f16_range(pixels);
            }
        }
    }
    if bad {
        return Err("Decoded image exceeds finite float16 color range".into());
    }
    Ok(())
}

pub fn to_working(
    image: &mut Rgba32FImage,
    settings: ColorSettings,
    space: Option<ColorSpace>,
    icc: Option<&[u8]>,
) -> Result<(), String> {
    WorkingTransform::new(settings, space, icc)?.apply(image)
}

fn cmyk_rendering_intent(source: &moxcms::ColorProfile) -> moxcms::RenderingIntent {
    use moxcms::RenderingIntent;
    let available = |intent: RenderingIntent| match intent {
        RenderingIntent::Perceptual => source.lut_a_to_b_perceptual.is_some(),
        RenderingIntent::RelativeColorimetric | RenderingIntent::AbsoluteColorimetric => {
            source.lut_a_to_b_colorimetric.is_some()
        }
        RenderingIntent::Saturation => source.lut_a_to_b_saturation.is_some(),
    };
    if available(source.rendering_intent) {
        source.rendering_intent
    } else if available(RenderingIntent::Perceptual) {
        RenderingIntent::Perceptual
    } else if available(RenderingIntent::RelativeColorimetric) {
        RenderingIntent::RelativeColorimetric
    } else if available(RenderingIntent::Saturation) {
        RenderingIntent::Saturation
    } else {
        source.rendering_intent
    }
}

/// Convert raw 8-bit ink-coverage CMYK samples (4 bytes/pixel: C, M, Y, K in
/// 0..=255 where 0 is 0% ink and 255 is 100% ink) using an embedded CMYK ICC
/// profile into a linear working-space `Rgba32FImage` (alpha = 1.0).
pub fn cmyk8_icc_to_working(
    cmyk: &[u8],
    width: u32,
    height: u32,
    settings: ColorSettings,
    icc: &[u8],
) -> Result<Rgba32FImage, String> {
    use moxcms::{
        ColorProfile, DataColorSpace, Layout, ParsingOptions, ToneReprCurve, TransformOptions,
    };
    if icc.len() > 4 * 1024 * 1024 {
        return Err("ICC profile exceeds 4 MiB".into());
    }
    let expected = (width as usize)
        .checked_mul(height as usize)
        .and_then(|n| n.checked_mul(4))
        .ok_or("CMYK image dimensions overflow")?;
    if width == 0 || height == 0 || cmyk.len() != expected {
        return Err("CMYK image buffer length mismatch".into());
    }
    #[cfg(any(test, feature = "test-support"))]
    ICC_PREPARATIONS.with(|n| n.set(n.get() + 1));
    let source = ColorProfile::new_from_slice_with_options(
        icc,
        ParsingOptions {
            max_profile_size: 4 * 1024 * 1024,
            max_allowed_clut_size: 4 * 1024 * 1024,
            max_allowed_trc_size: 40000,
        },
    )
    .map_err(|e| format!("Invalid ICC profile: {e}"))?;
    if source.color_space != DataColorSpace::Cmyk {
        return Err(
            "ICC source must be CMYK for CMYK pixels; profile color space does not match decoder layout"
                .into(),
        );
    }
    if source.cicp.is_some_and(|c| {
        matches!(
            c.transfer_characteristics,
            moxcms::TransferCharacteristics::Smpte2084 | moxcms::TransferCharacteristics::Hlg
        )
    }) {
        return Err(
            "HDR ICC luminance normalization is not defined; import a cICP-tagged PQ/HLG PNG"
                .into(),
        );
    }
    let mut target = ColorProfile::new_srgb();
    let linear = Some(ToneReprCurve::Lut(Vec::new()));
    target.red_trc = linear.clone();
    target.green_trc = linear.clone();
    target.blue_trc = linear;
    target.cicp = None;
    let options = TransformOptions {
        rendering_intent: cmyk_rendering_intent(&source),
        prefer_fixed_point: false,
        allow_extended_range_rgb_xyz: true,
        ..Default::default()
    };
    let transform = source
        .create_transform_f32(Layout::Rgba, &target, Layout::Rgba, options)
        .map_err(|e| format!("Unsupported ICC transform: {e}"))?;
    let mut out = Vec::new();
    out.try_reserve_exact(expected)
        .map_err(|e| format!("Cannot allocate decoded CMYK image: {e}"))?;
    out.resize(expected, 0.0f32);
    let stride = width as usize * 4;
    let mut in_row = vec![0.0f32; stride];
    let encoded_p3 = settings
        .uses_encoded_p3()
        .then(|| settings.prepare_to_working(ColorSpace::LinearSrgb));
    let mut bad = false;
    for (src_row, dst_row) in cmyk.chunks_exact(stride).zip(out.chunks_exact_mut(stride)) {
        for (dst, &src) in in_row.iter_mut().zip(src_row.iter()) {
            *dst = f32::from(src) * (1.0 / 255.0);
        }
        transform
            .transform(&in_row, dst_row)
            .map_err(|e| e.to_string())?;
        for px in dst_row.chunks_exact_mut(4) {
            px[3] = 1.0;
            if let Some(transform) = &encoded_p3 {
                let rgb = transform.apply_linear_srgb([
                    f64::from(px[0]),
                    f64::from(px[1]),
                    f64::from(px[2]),
                ]);
                px[0] = rgb[0] as f32;
                px[1] = rgb[1] as f32;
                px[2] = rgb[2] as f32;
            }
            bad |= f32_exceeds_f16_range(px[0])
                | f32_exceeds_f16_range(px[1])
                | f32_exceeds_f16_range(px[2]);
        }
    }
    if bad {
        return Err("Decoded image exceeds finite float16 color range".into());
    }
    Rgba32FImage::from_raw(width, height, out)
        .ok_or_else(|| "Decoded CMYK image buffer length mismatch".into())
}

/// Decode a 4-channel CMYK or Adobe YCCK JPEG that carries an embedded ICC
/// profile directly from its raw CMYK/YCCK samples through `moxcms`, preserving
/// print colorimetry instead of letting `image::codecs::jpeg` discard the CMYK
/// channels before ICC conversion.
///
/// Returns `Ok(None)` for non-JPEG inputs, non-CMYK JPEGs, or untagged CMYK
/// JPEGs (which keep the standard `image` decoder path).
pub fn decode_cmyk_icc_jpeg<F>(
    bytes: &[u8],
    settings: ColorSettings,
    max_width: u32,
    max_height: u32,
    max_alloc: u64,
    admit: F,
) -> Result<Option<Rgba32FImage>, String>
where
    F: FnOnce(u32, u32) -> Result<(), String>,
{
    let Some((mut rgba, orientation)) =
        decode_cmyk_icc_jpeg_raw(bytes, settings, max_width, max_height, max_alloc, admit)?
    else {
        return Ok(None);
    };
    if orientation != image::metadata::Orientation::NoTransforms {
        let mut dyn_img = image::DynamicImage::ImageRgba32F(rgba);
        dyn_img.apply_orientation(orientation);
        rgba = dyn_img.into_rgba32f();
    }
    Ok(Some(rgba))
}

/// Decode a CMYK/YCCK ICC-tagged JPEG in stored DCT pixel order without
/// applying EXIF orientation, returning its parsed EXIF orientation separately.
/// Used by PDF `/DCTDecode` import (ISO 32000-1 ignores EXIF orientation).
pub fn decode_cmyk_icc_jpeg_raw<F>(
    bytes: &[u8],
    settings: ColorSettings,
    max_width: u32,
    max_height: u32,
    max_alloc: u64,
    admit: F,
) -> Result<Option<(Rgba32FImage, image::metadata::Orientation)>, String>
where
    F: FnOnce(u32, u32) -> Result<(), String>,
{
    use zune_core::bytestream::ZCursor;
    use zune_core::colorspace::ColorSpace as ZuneColorSpace;
    use zune_core::options::DecoderOptions;

    if !bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Ok(None);
    }
    let header_options = DecoderOptions::default()
        .set_strict_mode(false)
        .set_max_width(usize::MAX)
        .set_max_height(usize::MAX);
    let mut header_decoder =
        zune_jpeg::JpegDecoder::new_with_options(ZCursor::new(bytes), header_options);
    if header_decoder.decode_headers().is_err() {
        return Ok(None);
    }
    let Some(input_space @ (ZuneColorSpace::CMYK | ZuneColorSpace::YCCK)) =
        header_decoder.input_colorspace()
    else {
        return Ok(None);
    };
    let Some(icc) = header_decoder.icc_profile() else {
        return Ok(None);
    };
    if icc.len() > 4 * 1024 * 1024 {
        return Err("ICC profile exceeds 4 MiB".into());
    }
    let (w_usize, h_usize) = header_decoder
        .dimensions()
        .ok_or("Missing JPEG dimensions")?;
    let width = u32::try_from(w_usize).map_err(|_| "JPEG width out of range")?;
    let height = u32::try_from(h_usize).map_err(|_| "JPEG height out of range")?;
    if width == 0 || height == 0 || width > max_width || height > max_height {
        return Err("JPEG dimensions exceed decoder limits".into());
    }
    admit(width, height)?;
    let raw_bytes = u64::from(width)
        .checked_mul(u64::from(height))
        .and_then(|n| n.checked_mul(4))
        .ok_or("JPEG dimensions overflow")?;
    if raw_bytes > max_alloc {
        return Err("Decoded image exceeds allocation limit".into());
    }
    let orientation = match header_decoder.exif() {
        Some(exif) => exif_orientation(exif)?,
        None => image::metadata::Orientation::NoTransforms,
    };
    let decode_options = DecoderOptions::default()
        .set_strict_mode(false)
        .set_max_width(max_width as usize)
        .set_max_height(max_height as usize)
        .jpeg_set_out_colorspace(input_space);
    let mut decoder = zune_jpeg::JpegDecoder::new_with_options(ZCursor::new(bytes), decode_options);
    let mut raw = decoder
        .decode()
        .map_err(|e| format!("CMYK JPEG decode failed: {e:?}"))?;
    if raw.len() != raw_bytes as usize {
        return Err("Decoded CMYK JPEG buffer length mismatch".into());
    }
    match input_space {
        ZuneColorSpace::CMYK => {
            // Adobe/Photoshop/libjpeg/zune-jpeg store 4-channel CMYK inverted
            // (255 = 0% ink, 0 = 100% ink). Convert to standard ICC ink values.
            for px in raw.chunks_exact_mut(4) {
                px[0] = 255 - px[0];
                px[1] = 255 - px[1];
                px[2] = 255 - px[2];
                px[3] = 255 - px[3];
            }
        }
        ZuneColorSpace::YCCK => {
            // Adobe YCCK encodes (C, M, Y) in JFIF YCbCr and K inverted as
            // (255 - K), matching zune-jpeg's `color_convert_ycck_to_rgb`.
            for px in raw.chunks_exact_mut(4) {
                let y = f32::from(px[0]);
                let cb = f32::from(px[1]) - 128.0;
                let cr = f32::from(px[2]) - 128.0;
                px[0] = (y + 1.402 * cr).round().clamp(0.0, 255.0) as u8;
                px[1] = (y - 0.344136 * cb - 0.714136 * cr)
                    .round()
                    .clamp(0.0, 255.0) as u8;
                px[2] = (y + 1.772 * cb).round().clamp(0.0, 255.0) as u8;
                px[3] = 255 - px[3];
            }
        }
        _ => unreachable!(),
    }
    let rgba = cmyk8_icc_to_working(&raw, width, height, settings, &icc)?;
    Ok(Some((rgba, orientation)))
}

#[cfg(test)]
#[path = "image_color_prepared_tests.rs"]
mod prepared_tests;

pub fn to_sdr_working(
    image: &mut Rgba32FImage,
    space: Option<ColorSpace>,
    icc: Option<&[u8]>,
) -> Result<(), String> {
    if matches!(space, Some(ColorSpace::Pq | ColorSpace::Hlg)) {
        return Err("HDR bitmap requires a color-managed document; source bytes retained".into());
    }
    to_working(image, ColorSettings::default(), space, icc)
}

/// Tagged bitmaps in an SDR document still require a source-profile transform.
/// Reuse the managed decoder, then encode the sRGB destination before the
/// existing RGBA8 storage boundary. Source asset bytes remain untouched.
pub fn to_sdr(
    image: &mut Rgba32FImage,
    space: Option<ColorSpace>,
    icc: Option<&[u8]>,
) -> Result<(), String> {
    to_sdr_working(image, space, icc)?;
    let transform = ColorSettings::default().prepare_from_working(ColorSpace::Srgb);
    for pixel in image.pixels_mut() {
        let rgb = transform.apply([
            f64::from(pixel[0]),
            f64::from(pixel[1]),
            f64::from(pixel[2]),
        ]);
        for channel in 0..3 {
            pixel[channel] = rgb[channel].clamp(0.0, 1.0) as f32;
        }
    }
    Ok(())
}

/// Store encoded sRGB bytes in the renderer's premultiplied RGBA8 surface.
/// The divisor 255 is odd, so an exact byte product cannot land on a half tie.
#[inline]
pub fn premultiplied_srgb8([r, g, b, alpha]: [u8; 4]) -> Pixel {
    #[cfg(target_arch = "aarch64")]
    {
        // Compensated multiply: round(x*r_lo + x*r_hi) is bit-identical to
        // IEEE x/255 for every byte 0..=255 (exhaustively verified), and maps
        // to one fmul plus one fmla instead of a scalar/vector fdiv.
        const R_HI: f32 = 1.0 / 255.0;
        const R_LO: f32 = -2.319_175_824e-10;
        #[inline(always)]
        fn unorm8_to_f32(byte: u8) -> f32 {
            let x = f32::from(byte);
            x.mul_add(R_HI, x * R_LO)
        }
        let alpha_u16 = u16::from(alpha);
        let premultiply =
            |channel: u8| unorm8_to_f32(((u16::from(channel) * alpha_u16 + 127) / 255) as u8);
        Pixel([
            premultiply(r),
            premultiply(g),
            premultiply(b),
            unorm8_to_f32(alpha),
        ])
    }
    #[cfg(not(target_arch = "aarch64"))]
    {
        let alpha = u16::from(alpha);
        let premultiply = |channel| f32::from((u16::from(channel) * alpha + 127) / 255) / 255.;
        Pixel([
            premultiply(r),
            premultiply(g),
            premultiply(b),
            f32::from(alpha) / 255.,
        ])
    }
}

/// Batch conversion of straight sRGB8 RGBA bytes into premultiplied `Pixel`s,
/// bit-identical to `premultiplied_srgb8` across all 65,536 `(channel, alpha)` pairs.
#[inline]
pub fn premultiplied_srgb8_slice(src_rgba8: &[u8], dst: &mut [Pixel]) {
    futureox_design_native_accel::premultiplied_srgb8_pixels(src_rgba8, dst);
}

/// Batch conversion of straight sRGB8 RGBA bytes into flat premultiplied RGBA32F words,
/// bit-identical to `premultiplied_srgb8` across all 65,536 `(channel, alpha)` pairs.
#[inline]
pub fn premultiplied_srgb8_f32_slice(src_rgba8: &[u8], dst_f32: &mut [f32]) {
    futureox_design_native_accel::premultiplied_srgb8_batch(src_rgba8, dst_f32);
}

fn encode_sdr_channel(linear: f32) -> f32 {
    srgb_encode(f64::from(linear)).clamp(0., 1.) as f32
}

/// Exact legacy SDR storage quantization for opaque source pixels. Each
/// threshold is the first representable f32 whose encoded, cast, scaled and
/// ties-to-even rounded value enters the next byte. The coarse table only
/// bounds the lookup; it never approximates the transfer or the rounding.
pub struct SdrStorage {
    thresholds: [f32; 255],
    coarse: [u8; 4096],
    /// Single-load carry-propagation table (`16 KiB`, L1-resident):
    /// `packed_buckets[0] = 0` is the sub-threshold sentinel; entry `1 + offset`
    /// packs `(lo << 16) | bias` where `bias = 0x1_0000 - (threshold_bits & 0x7fff)`
    /// if `thresholds[lo]` lies inside that `bits >> 15` bucket, or `0` otherwise.
    /// `((entry + (xb & 0x7fff)) >> 16) as u8` computes exact `lo + (x >= th[lo])`
    /// in one L1 load + integer add + shift (zero dependent load, zero FP compare).
    packed_buckets: [u32; 4096],
    first_bit_bucket_m1: u32,
}

impl SdrStorage {
    pub fn shared() -> &'static Self {
        static LOOKUP: std::sync::OnceLock<SdrStorage> = std::sync::OnceLock::new();
        LOOKUP.get_or_init(|| {
            let thresholds = std::array::from_fn(|i| {
                let code = (i + 1) as f32;
                let mut low = 0u32;
                let mut high = 1f32.to_bits();
                while low < high {
                    let middle = low + (high - low) / 2;
                    let quantized =
                        (encode_sdr_channel(f32::from_bits(middle)) * 255.).round_ties_even();
                    if quantized < code {
                        low = middle + 1;
                    } else {
                        high = middle;
                    }
                }
                f32::from_bits(low)
            });
            let coarse = std::array::from_fn(|i| {
                thresholds.partition_point(|&threshold| threshold <= i as f32 / 4096.) as u8
            });
            // Float-bit bucket method (craft-libs PR #9793) compressed into a
            // single-load carry-propagation LUT (TAOCP Vol. 4A §7.1.3 /
            // Hacker's Delight): slot 0 is the sub-threshold zero sentinel.
            let first_bit_bucket = thresholds[0].to_bits() >> 15;
            let last_bit_bucket = 1f32.to_bits() >> 15;
            let bit_bucket_len = (last_bit_bucket - first_bit_bucket + 1) as usize;
            assert!(first_bit_bucket > 0 && 1 + bit_bucket_len <= 4096);
            let mut packed_buckets = [0u32; 4096];
            for offset in 0..bit_bucket_len {
                let bucket_id = first_bit_bucket + offset as u32;
                let lower = f32::from_bits(bucket_id << 15);
                let upper = f32::from_bits((bucket_id << 15) | 0x7fff);
                let lo = thresholds.partition_point(|&threshold| threshold <= lower);
                let hi = thresholds.partition_point(|&threshold| threshold <= upper);
                debug_assert!(
                    hi - lo <= 1,
                    "at most one threshold per 15-bit float bucket"
                );
                let bias = if lo < 255 && (thresholds[lo].to_bits() >> 15) == bucket_id {
                    let t_lo = thresholds[lo].to_bits() & 0x7fff;
                    debug_assert!(t_lo > 0);
                    0x1_0000 - t_lo
                } else {
                    0
                };
                packed_buckets[1 + offset] = ((lo as u32) << 16) | bias;
            }
            Self {
                thresholds,
                coarse,
                packed_buckets,
                first_bit_bucket_m1: first_bit_bucket - 1,
            }
        })
    }

    fn channel(&self, linear: f32) -> f32 {
        if linear == 0. {
            return linear; // Retain the existing signed-zero storage boundary.
        }
        if linear < 0. {
            return 0.;
        }
        if linear >= 1. {
            return 1.;
        }
        if linear.is_nan() {
            return (encode_sdr_channel(linear) * 255.).round_ties_even() / 255.;
        }
        self.bit_code(linear) as f32 / 255.
    }

    #[inline(always)]
    fn bit_code(&self, linear: f32) -> u8 {
        let xb = linear.to_bits();
        let index = ((xb >> 15).saturating_sub(self.first_bit_bucket_m1) as usize).min(4095);
        ((self.packed_buckets[index].wrapping_add(xb & 0x7fff)) >> 16) as u8
    }

    /// Exact encoded sRGB byte for one linear working-space channel.
    /// Matches `srgb_encode(f64::from(linear)).clamp(0., 1.) as f32`,
    /// followed by `(v.clamp(0., 1.) * 255.).round_ties_even() as u8`,
    /// without evaluating `powf` per pixel. Uses a single L1-resident
    /// carry-propagation LUT load, never approximating the curve.
    #[inline(always)]
    pub fn srgb_byte(&self, linear: f32) -> u8 {
        // Branchless select compiles to fcmp + fcsel/fmin on AArch64; NaN and
        // non-positive inputs select 0, which maps to sentinel slot 0 / code 0.
        let x = if linear > 0. { linear.min(1.) } else { 0. };
        self.bit_code(x)
    }

    /// Exact default `ColorOutput` (sRGB, Clip) RGBA8 bytes for one
    /// premultiplied working-space pixel when encoded-P3 compositing is off.
    #[inline]
    pub fn srgb_rgba8(&self, pixel: Pixel) -> [u8; 4] {
        let mut out = [0u8; 4];
        self.srgb_rgba8_into(pixel, &mut out);
        out
    }

    /// Write default sRGB RGBA8 bytes directly into a 4-byte output slot.
    #[inline(always)]
    pub fn srgb_rgba8_into(&self, pixel: Pixel, dst: &mut [u8]) {
        let [r, g, b, a] = pixel.0;
        if a.to_bits() == 0x3f80_0000 {
            dst[0] = self.srgb_byte(r);
            dst[1] = self.srgb_byte(g);
            dst[2] = self.srgb_byte(b);
            dst[3] = 255;
            return;
        }
        let rgb = pixel.rgb();
        dst[0] = self.srgb_byte(rgb[0]);
        dst[1] = self.srgb_byte(rgb[1]);
        dst[2] = self.srgb_byte(rgb[2]);
        dst[3] = (a.clamp(0., 1.) * 255.).round_ties_even() as u8;
    }

    pub fn pixel(&self, [r, g, b, a]: [f32; 4]) -> Pixel {
        if a == 1. {
            Pixel([self.channel(r), self.channel(g), self.channel(b), a])
        } else {
            Pixel::rgba(
                encode_sdr_channel(r),
                encode_sdr_channel(g),
                encode_sdr_channel(b),
                a,
            )
            .rgba8_quantized()
        }
    }

    /// SIMD-accelerated batch `SdrStorage::pixel` over flat linear RGBA32F slices into `dst`.
    /// Opaque finite pixels run through hardware gather/LUT SIMD; translucent or NaN pixels
    /// delegate to exact scalar `self.pixel` so output is 0-ULP bit-identical.
    pub fn encode_pixels(&self, src_f32x4: &[f32], dst: &mut [Pixel]) {
        const CHUNK: usize = 4096;
        let total = (src_f32x4.len() / 4).min(dst.len());
        let mut flags = [0_u8; CHUNK];
        let mut offset = 0;
        while offset < total {
            let n = (total - offset).min(CHUNK);
            let src_chunk = &src_f32x4[offset * 4..(offset + n) * 4];
            let dst_chunk = &mut dst[offset..offset + n];
            let flagged = futureox_design_native_accel::sdr_storage_encode_pixels(
                src_chunk,
                dst_chunk,
                &self.thresholds,
                &self.coarse,
                &mut flags[..n],
            );
            if flagged > 0 {
                for i in 0..n {
                    if flags[i] != 0 {
                        let base = i * 4;
                        dst_chunk[i] = self.pixel([
                            src_chunk[base],
                            src_chunk[base + 1],
                            src_chunk[base + 2],
                            src_chunk[base + 3],
                        ]);
                    }
                }
            }
            offset += n;
        }
    }

    /// In-place SIMD-accelerated batch `SdrStorage::pixel` over a flat linear RGBA32F slice.
    pub fn encode_in_place(&self, pixels_f32x4: &mut [f32]) {
        const CHUNK: usize = 4096;
        let total = pixels_f32x4.len() / 4;
        let mut flags = [0_u8; CHUNK];
        let mut offset = 0;
        while offset < total {
            let n = (total - offset).min(CHUNK);
            let chunk = &mut pixels_f32x4[offset * 4..(offset + n) * 4];
            let flagged = futureox_design_native_accel::sdr_storage_encode_in_place_f32x4(
                chunk,
                &self.thresholds,
                &self.coarse,
                &mut flags[..n],
            );
            if flagged > 0 {
                for i in 0..n {
                    if flags[i] != 0 {
                        let base = i * 4;
                        let px = self.pixel([
                            chunk[base],
                            chunk[base + 1],
                            chunk[base + 2],
                            chunk[base + 3],
                        ]);
                        chunk[base..base + 4].copy_from_slice(&px.0);
                    }
                }
            }
            offset += n;
        }
    }
}

/// Convert flat premultiplied working-space RGBA32F pixels to exact encoded
/// sRGB RGBA8 for the default `ColorOutput` (sRGB, Clip) when the document is
/// not compositing in encoded Display P3.
pub fn encode_srgb_rgba8_f32(values: &[f32], out: &mut [u8]) {
    let storage = SdrStorage::shared();
    const BLOCK: usize = 16;
    let mut in_blocks = values.chunks_exact(BLOCK * 4);
    let mut out_blocks = out.chunks_exact_mut(BLOCK * 4);
    for (src, dst) in in_blocks.by_ref().zip(out_blocks.by_ref()) {
        let mut any_nonzero_alpha = 0u32;
        let mut any_non_opaque = 0u32;
        for k in 0..BLOCK {
            let ab = src[k * 4 + 3].to_bits();
            any_nonzero_alpha |= ab & 0x7fff_ffff;
            any_non_opaque |= ab ^ 0x3f80_0000;
        }
        if any_nonzero_alpha == 0 {
            dst.fill(0);
        } else if any_non_opaque == 0 {
            for k in 0..BLOCK {
                let s = k * 4;
                dst[s] = storage.srgb_byte(src[s]);
                dst[s + 1] = storage.srgb_byte(src[s + 1]);
                dst[s + 2] = storage.srgb_byte(src[s + 2]);
                dst[s + 3] = 255;
            }
        } else {
            for (p, slot) in src.chunks_exact(4).zip(dst.chunks_exact_mut(4)) {
                storage.srgb_rgba8_into(Pixel([p[0], p[1], p[2], p[3]]), slot);
            }
        }
    }
    for (p, slot) in in_blocks
        .remainder()
        .chunks_exact(4)
        .zip(out_blocks.into_remainder().chunks_exact_mut(4))
    {
        storage.srgb_rgba8_into(Pixel([p[0], p[1], p[2], p[3]]), slot);
    }
}

/// Convert premultiplied working-space `Pixel`s to exact encoded sRGB RGBA8
/// for the default `ColorOutput` (sRGB, Clip) when not compositing in encoded P3.
pub fn encode_srgb_rgba8_pixels(pixels: &[Pixel], out: &mut [u8]) {
    let storage = SdrStorage::shared();
    const BLOCK: usize = 16;
    let mut in_blocks = pixels.chunks_exact(BLOCK);
    let mut out_blocks = out.chunks_exact_mut(BLOCK * 4);
    for (src, dst) in in_blocks.by_ref().zip(out_blocks.by_ref()) {
        let mut any_nonzero_alpha = 0u32;
        let mut any_non_opaque = 0u32;
        for p in src {
            let ab = p.0[3].to_bits();
            any_nonzero_alpha |= ab & 0x7fff_ffff;
            any_non_opaque |= ab ^ 0x3f80_0000;
        }
        if any_nonzero_alpha == 0 {
            dst.fill(0);
        } else if any_non_opaque == 0 {
            for (p, slot) in src.iter().zip(dst.chunks_exact_mut(4)) {
                slot[0] = storage.srgb_byte(p.0[0]);
                slot[1] = storage.srgb_byte(p.0[1]);
                slot[2] = storage.srgb_byte(p.0[2]);
                slot[3] = 255;
            }
        } else {
            for (p, slot) in src.iter().zip(dst.chunks_exact_mut(4)) {
                storage.srgb_rgba8_into(*p, slot);
            }
        }
    }
    for (pixel, slot) in in_blocks
        .remainder()
        .iter()
        .zip(out_blocks.into_remainder().chunks_exact_mut(4))
    {
        storage.srgb_rgba8_into(*pixel, slot);
    }
}

#[cfg(test)]
mod sdr_storage_tests {
    use super::{
        ColorSettings, ColorSpace, Pixel, SdrStorage, encode_sdr_channel, encode_srgb_rgba8_f32,
        encode_srgb_rgba8_pixels, premultiplied_srgb8, to_sdr_working,
    };
    use crate::color::ColorOutput;

    fn verify_pixel(samples: [f32; 4]) {
        let [r, g, b, a] = samples;
        let reference = Pixel::rgba(
            encode_sdr_channel(r),
            encode_sdr_channel(g),
            encode_sdr_channel(b),
            a,
        )
        .rgba8_quantized();
        assert_eq!(
            SdrStorage::shared().pixel(samples).0.map(f32::to_bits),
            reference.0.map(f32::to_bits),
            "{samples:?}"
        );
    }

    #[test]
    fn byte_storage_matches_both_legacy_srgb_paths_for_every_alpha() {
        let bytes = image::RgbaImage::from_fn(256, 256, |channel, alpha| {
            let channel = channel as u8;
            image::Rgba([channel, 255 - channel, channel.rotate_left(3), alpha as u8])
        });
        let encoded = image::DynamicImage::ImageRgba8(bytes.clone()).into_rgba32f();
        let mut linear = encoded.clone();
        to_sdr_working(&mut linear, Some(ColorSpace::Srgb), None).unwrap();
        for ((bytes, encoded), linear) in bytes.pixels().zip(encoded.pixels()).zip(linear.pixels())
        {
            let [r, g, b, a] = encoded.0;
            let actual = premultiplied_srgb8(bytes.0).0.map(f32::to_bits);
            assert_eq!(
                actual,
                Pixel::rgba(r, g, b, a)
                    .rgba8_quantized()
                    .0
                    .map(f32::to_bits)
            );
            assert_eq!(
                actual,
                SdrStorage::shared().pixel(linear.0).0.map(f32::to_bits)
            );
        }
    }

    #[test]
    fn premultiplied_srgb8_compensated_multiply_matches_divide_for_all_byte_pairs() {
        for alpha in 0..=255_u8 {
            for channel in 0..=255_u8 {
                let expected_alpha = f32::from(alpha) / 255.;
                let expected_channel =
                    f32::from((u16::from(channel) * u16::from(alpha) + 127) / 255) / 255.;
                let actual = premultiplied_srgb8([channel, channel, channel, alpha]);
                assert_eq!(
                    actual.0.map(f32::to_bits),
                    [
                        expected_channel,
                        expected_channel,
                        expected_channel,
                        expected_alpha
                    ]
                    .map(f32::to_bits),
                    "channel {channel} alpha {alpha}"
                );
            }
        }
    }

    #[test]
    fn opaque_sdr_lookup_preserves_thresholds_cells_and_alpha_boundaries() {
        for &threshold in &SdrStorage::shared().thresholds {
            let bits = threshold.to_bits();
            verify_pixel([
                f32::from_bits(bits - 1),
                threshold,
                f32::from_bits(bits + 1),
                1.,
            ]);
        }
        for i in 0..=4096 {
            let value = i as f32 / 4096.;
            let bits = value.to_bits();
            verify_pixel([
                f32::from_bits(bits.saturating_sub(1)),
                value,
                f32::from_bits(bits + 1),
                1.,
            ]);
        }
        let mut bits = 1u32;
        for _ in 0..65_536 {
            bits = bits.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            let linear = f32::from_bits(bits % 1f32.to_bits());
            verify_pixel([linear, -linear, 1. - linear, 1.]);
        }
        for a in [0., 0.1, 0.5, 0.999, 1.] {
            verify_pixel([-0., 0.003_130_8, 1.25, a]);
        }
    }

    #[test]
    fn srgb_display_bytes_match_output_transform_thresholds_cells_and_pixels() {
        let storage = SdrStorage::shared();
        let transform = ColorSettings::default().prepare_output(ColorOutput::default());
        let reference = |linear: f32| -> u8 {
            let out = transform.apply(Pixel([linear, 0., 0., 1.]))[0];
            (out.clamp(0., 1.) * 255.).round_ties_even() as u8
        };
        for &threshold in &storage.thresholds {
            let bits = threshold.to_bits();
            for value in [bits.saturating_sub(1), bits, bits + 1] {
                let linear = f32::from_bits(value);
                assert_eq!(storage.srgb_byte(linear), reference(linear), "{linear:?}");
            }
        }
        for i in 0..=4096 {
            let value = i as f32 / 4096.;
            let bits = value.to_bits();
            for linear in [
                f32::from_bits(bits.saturating_sub(1)),
                value,
                f32::from_bits(bits + 1),
            ] {
                assert_eq!(storage.srgb_byte(linear), reference(linear), "{linear:?}");
            }
        }
        let mut bits = 1u32;
        for _ in 0..65_536 {
            bits = bits.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            let linear = f32::from_bits(bits);
            assert_eq!(storage.srgb_byte(linear), reference(linear), "{linear:?}");
        }
        for linear in [
            -1.,
            -0.,
            0.,
            f32::MIN_POSITIVE,
            f32::from_bits(1),
            1.,
            2.,
            f32::INFINITY,
            f32::NEG_INFINITY,
            f32::NAN,
            0.0031308,
            0.04045,
        ] {
            assert_eq!(storage.srgb_byte(linear), reference(linear), "{linear:?}");
        }
        let mut state = 0x9e37_79b9u32;
        let mut next = || {
            state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (state >> 8) as f32 / 16_777_216.
        };
        let mut pixels = Vec::with_capacity(1024);
        let mut flat = Vec::with_capacity(4096);
        for i in 0..1024 {
            let alpha = match i % 8 {
                0 => 0.,
                1 => 1.,
                2 => 0.5,
                3 => -0.25,
                4 => 1.5,
                5 => f32::NAN,
                6 => 1e-12,
                _ => next(),
            };
            let pixel = Pixel([next(), next(), next(), alpha]);
            flat.extend_from_slice(&pixel.0);
            pixels.push(pixel);
        }
        let expected: Vec<u8> = pixels
            .iter()
            .flat_map(|p| {
                transform
                    .apply(*p)
                    .map(|v| (v.clamp(0., 1.) * 255.).round_ties_even() as u8)
            })
            .collect();
        let mut actual = vec![0u8; flat.len()];
        encode_srgb_rgba8_f32(&flat, &mut actual);
        assert_eq!(actual, expected);
        actual.fill(0);
        encode_srgb_rgba8_pixels(&pixels, &mut actual);
        assert_eq!(actual, expected);
    }

    #[test]
    fn srgb_bit_buckets_have_at_most_one_transition_and_exact_outputs() {
        let storage = SdrStorage::shared();
        let transform = ColorSettings::default().prepare_output(ColorOutput::default());
        let reference = |linear: f32| -> u8 {
            let out = transform.apply(Pixel([linear, 0., 0., 1.]))[0];
            (out.clamp(0., 1.) * 255.).round_ties_even() as u8
        };
        assert_eq!(storage.packed_buckets.first().copied(), Some(0));
        let first_bucket = storage.first_bit_bucket_m1 + 1;
        let last_key = 1f32.to_bits() >> 15;
        let bucket_len = (last_key + 1 - first_bucket) as usize;
        for (offset, &packed) in storage.packed_buckets[1..]
            .iter()
            .take(bucket_len)
            .enumerate()
        {
            let lo = (packed >> 16) as u8;
            let bits = (first_bucket + offset as u32) << 15;
            let high = f32::from_bits(bits | 0x7fff);
            let upper = if high < 1. { high } else { 1. };
            let lo_expected = reference(f32::from_bits(bits));
            let hi_expected = reference(upper);
            assert_eq!(lo_expected, lo);
            assert!(
                hi_expected == lo || hi_expected == lo + 1,
                "bucket {offset}: {lo} -> {hi_expected}"
            );
            let mid = f32::from_bits((bits + (upper.to_bits() - bits) / 2).min(upper.to_bits()));
            for x in [
                f32::from_bits(bits),
                f32::from_bits(bits | 0x7fff).min(1.),
                mid,
            ] {
                assert_eq!(storage.srgb_byte(x), reference(x), "{x:?}");
            }
        }
        assert!(1 + bucket_len <= storage.packed_buckets.len());
        // Sub-threshold f32 with low 15 bits = 0x7fff must still map to sentinel 0.
        let sub_max = f32::from_bits((storage.first_bit_bucket_m1 << 15) | 0x7fff);
        assert_eq!(storage.srgb_byte(sub_max), 0);
        // Dark linear LUT bin 1 famously mis-rounds 0.00014; exact threshold keeps code 0.
        assert_eq!(storage.srgb_byte(0.00014), 0);
    }

    /// Exhaustive proof on this machine's libm/thresholds: all 1,065,353,217
    /// positive finite f32 bit patterns in (0, 1]. Run explicitly with `-- --ignored`.
    #[test]
    #[ignore = "exhaustive 1.065B f32 powf oracle sweep (~10s)"]
    fn srgb_bit_buckets_exhaustive_positive_f32_sweep() {
        let storage = SdrStorage::shared();
        let transform = ColorSettings::default().prepare_output(ColorOutput::default());
        let end = 1f32.to_bits();
        for bits in 1..=end {
            let linear = f32::from_bits(bits);
            let out = transform.apply(Pixel([linear, 0., 0., 1.]))[0];
            let expected = (out.clamp(0., 1.) * 255.).round_ties_even() as u8;
            let actual = storage.srgb_byte(linear);
            assert_eq!(actual, expected, "bits={bits:#x} linear={linear:?}");
        }
    }
}

#[cfg(test)]
mod exif_tests {
    use super::exif_orientation;
    use image::metadata::Orientation;
    fn tiff(little: bool, entries: &[(u16, u16, u32, u16)]) -> Vec<u8> {
        let mut bytes = if little {
            b"II\x2a\0\x08\0\0\0".to_vec()
        } else {
            b"MM\0\x2a\0\0\0\x08".to_vec()
        };
        fn short(out: &mut Vec<u8>, v: u16, little: bool) {
            out.extend(if little {
                v.to_le_bytes()
            } else {
                v.to_be_bytes()
            });
        }
        fn long(out: &mut Vec<u8>, v: u32, little: bool) {
            out.extend(if little {
                v.to_le_bytes()
            } else {
                v.to_be_bytes()
            });
        }
        short(&mut bytes, entries.len() as u16, little);
        for &(tag, kind, count, value) in entries {
            short(&mut bytes, tag, little);
            short(&mut bytes, kind, little);
            long(&mut bytes, count, little);
            short(&mut bytes, value, little);
            short(&mut bytes, 0, little);
        }
        long(&mut bytes, 0, little);
        bytes
    }
    #[test]
    fn primary_orientation_both_endians_and_opaque_unrelated_tags() {
        for little in [false, true] {
            for value in 1..=8 {
                let data = tiff(
                    little,
                    &[(0xc001, 0xffff, u32::MAX, 0xffff), (0x112, 3, 1, value)],
                );
                assert_eq!(
                    exif_orientation(&data).unwrap(),
                    Orientation::from_exif(value as u8).unwrap()
                );
            }
            assert_eq!(
                exif_orientation(&tiff(little, &[])).unwrap(),
                Orientation::NoTransforms
            );
            assert_eq!(
                exif_orientation(&tiff(little, &[(0xc001, 0xffff, u32::MAX, 0xffff)])).unwrap(),
                Orientation::NoTransforms
            );
        }
    }
    #[test]
    fn invalid_primary_orientation_is_rejected_without_identity_fallback() {
        for entry in [
            (0x112, 3, 1, 0),
            (0x112, 3, 1, 9),
            (0x112, 4, 1, 1),
            (0x112, 3, 2, 1),
        ] {
            assert!(exif_orientation(&tiff(false, &[entry])).is_err());
        }
        assert!(exif_orientation(&tiff(true, &[(0x112, 3, 1, 6), (0x112, 3, 1, 7)])).is_err());
        let valid = tiff(false, &[(0x112, 3, 1, 6)]);
        for end in 0..valid.len() {
            assert!(exif_orientation(&valid[..end]).is_err());
        }
        let mut invalid = valid;
        invalid[3] = 43;
        assert!(exif_orientation(&invalid).is_err());
        assert!(exif_orientation(&[0; 4 * 1024 * 1024 + 1]).is_err());
    }
    #[test]
    fn batch_premultiplied_srgb8_and_sdr_storage_match_scalar_bit_exact() {
        let mut bytes = Vec::with_capacity(515 * 4);
        for i in 0..515_usize {
            bytes.extend_from_slice(&[
                (i * 13) as u8,
                (255 - (i % 256)) as u8,
                (i * 7 + 3) as u8,
                (i % 256) as u8,
            ]);
        }
        let mut dst_pixels = vec![super::Pixel::default(); 515];
        let mut dst_f32 = vec![0.0_f32; 515 * 4];
        super::premultiplied_srgb8_slice(&bytes, &mut dst_pixels);
        super::premultiplied_srgb8_f32_slice(&bytes, &mut dst_f32);
        for i in 0..515 {
            let expected = super::premultiplied_srgb8([
                bytes[i * 4],
                bytes[i * 4 + 1],
                bytes[i * 4 + 2],
                bytes[i * 4 + 3],
            ]);
            assert_eq!(
                dst_pixels[i].0.map(f32::to_bits),
                expected.0.map(f32::to_bits)
            );
            assert_eq!(
                [
                    dst_f32[i * 4].to_bits(),
                    dst_f32[i * 4 + 1].to_bits(),
                    dst_f32[i * 4 + 2].to_bits(),
                    dst_f32[i * 4 + 3].to_bits(),
                ],
                expected.0.map(f32::to_bits)
            );
        }

        let storage = super::SdrStorage::shared();
        let mut linear = Vec::with_capacity(67 * 4);
        for i in 0..67_usize {
            let a = if i % 11 == 0 { 0.5 } else { 1.0 };
            let r = if i == 3 {
                -0.0
            } else if i == 19 {
                f32::NAN
            } else {
                (i as f32) / 60.0 - 0.05
            };
            linear.extend_from_slice(&[r, (i as f32) / 64.0, 1.0 - (i as f32) / 70.0, a]);
        }
        let mut out_px = vec![super::Pixel::default(); 67];
        storage.encode_pixels(&linear, &mut out_px);
        let mut in_place = linear.clone();
        storage.encode_in_place(&mut in_place);
        for i in 0..67 {
            let exp = storage.pixel([
                linear[i * 4],
                linear[i * 4 + 1],
                linear[i * 4 + 2],
                linear[i * 4 + 3],
            ]);
            assert_eq!(out_px[i].0.map(f32::to_bits), exp.0.map(f32::to_bits));
            assert_eq!(
                [
                    in_place[i * 4].to_bits(),
                    in_place[i * 4 + 1].to_bits(),
                    in_place[i * 4 + 2].to_bits(),
                    in_place[i * 4 + 3].to_bits(),
                ],
                exp.0.map(f32::to_bits)
            );
        }
    }
}
