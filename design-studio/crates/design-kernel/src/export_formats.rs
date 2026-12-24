//! Encoders consume the exact CPU PNG result. They never change live preview.
//! WebP is lossless RGBA; JPEG explicitly flattens to white at quality 100;
//! PDF embeds the raster at its authored size with a separate alpha mask.
//! TIFF is classic big-endian, 8-bit, uncompressed, chunky RGBA with
//! unassociated alpha and the same sRGB or Display P3 ICC profile.
//! HEIC is a real `ftypheic` still: lossless HEVC I_PCM, 4:4:4 identity
//! RGB, straight alpha in an auxiliary image, and that same ICC profile.
//! JPEG, WebP, PDF, TIFF and HEIC tag those samples. They do not leave
//! DeviceRGB or an untagged bitmap for a viewer to assign another profile.
#[cfg(feature = "extra-raster-formats")]
use image::ImageEncoder;

use futureox_design_formats::{
    jpeg::{encode_progressive_jpeg, jpeg_roundtrip_flat_blocks},
    png_crc32,
};

fn max_pixels() -> u64 { crate::capacity::export_max_pixels() }
const COLOR_TAG_ERROR: &str =
    "JPEG/WebP/PDF/TIFF/HEIC can tag sRGB or Display P3. Export PNG for other color spaces.";

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, serde::Deserialize)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
pub struct TranscodeExtraOptions {
    pub quality: Option<u8>,
    pub matte: Option<[u8; 3]>,
    pub save_for_web: bool,
    pub interlace_png: bool,
    pub progressive_jpeg: bool,
}

pub fn transcode(png: &[u8], format: &str, scale: f64) -> Result<Vec<u8>, String> {
    transcode_with_full_options(png, format, scale, TranscodeExtraOptions::default())
}

pub fn transcode_with_quality(
    png: &[u8],
    format: &str,
    scale: f64,
    quality: Option<u8>,
) -> Result<Vec<u8>, String> {
    transcode_with_full_options(
        png,
        format,
        scale,
        TranscodeExtraOptions {
            quality,
            ..Default::default()
        },
    )
}

pub fn transcode_with_options(
    png: &[u8],
    format: &str,
    scale: f64,
    quality: Option<u8>,
    matte: Option<[u8; 3]>,
) -> Result<Vec<u8>, String> {
    transcode_with_full_options(
        png,
        format,
        scale,
        TranscodeExtraOptions {
            quality,
            matte,
            ..Default::default()
        },
    )
}

pub fn transcode_with_full_options(
    png: &[u8],
    format: &str,
    scale: f64,
    options: TranscodeExtraOptions,
) -> Result<Vec<u8>, String> {
    let quality = options.quality;
    let matte = options.matte;
    if let Some(q) = quality
        && !(1..=100).contains(&q)
    {
        return Err("Export quality must be between 1 and 100".into());
    }
    if png.len() > 64 * 1024 * 1024 || !png.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err("Expected bounded PNG input".into());
    }
    if !scale.is_finite() || !(0.001..=128.).contains(&scale) {
        return Err("Invalid export scale".into());
    }
    if format == "png" {
        if !options.save_for_web && !options.interlace_png {
            return Ok(png.to_vec());
        }
        return reencode_png(png, options.save_for_web, options.interlace_png);
    }
    if format == "clipboard-png" {
        if tagged_space(png)? != crate::color::ColorSpace::Srgb {
            return Err("Clipboard PNG requires encoded sRGB".into());
        }
        let (width, height, rgba) = png_straight_rgba8(png, "Clipboard PNG")?;
        let mut bytes = Vec::new();
        let mut info = png::Info::with_size(width, height);
        info.color_type = png::ColorType::Rgba;
        info.bit_depth = png::BitDepth::Eight;
        info.srgb = Some(png::SrgbRenderingIntent::Perceptual);
        info.pixel_dims = crate::export::png_pixel_dims(scale);
        let encoder =
            png::Encoder::with_info(&mut bytes, info).map_err(|error| error.to_string())?;
        encoder
            .write_header()
            .and_then(|mut writer| writer.write_image_data(&rgba))
            .map_err(|error| error.to_string())?;
        return Ok(bytes);
    }
    if !matches!(format, "jpeg" | "webp" | "pdf" | "tiff" | "heic" | "heif") {
        return Err("Unsupported export encoder".into());
    }
    let space = tagged_space(png)?;
    let profile = match space {
        crate::color::ColorSpace::DisplayP3 => crate::export::display_p3_icc_profile()?,
        crate::color::ColorSpace::Srgb => crate::export::srgb_icc_profile()?,
        _ => return Err(COLOR_TAG_ERROR.into()),
    };
    if matches!(format, "tiff" | "heic" | "heif") {
        let label = if format == "tiff" { "TIFF" } else { "HEIC" };
        let (w, h, rgba) = png_straight_rgba8(png, label)?;
        if format == "tiff" {
            return encode_baseline_tiff(&rgba, w, h, scale, &profile);
        }
        let primaries = match space {
            crate::color::ColorSpace::DisplayP3 => 12,
            crate::color::ColorSpace::Srgb => 1,
            _ => return Err(COLOR_TAG_ERROR.into()),
        };
        #[cfg(feature = "heic-export")]
        return crate::heic_export::encode(&rgba, w, h, &profile, primaries);
        #[cfg(not(feature = "heic-export"))]
        {
            let _ = (&rgba, w, h, &profile, primaries);
            return Err("HEIC export is disabled in this kernel build".into());
        }
    }
    let reader =
        image::ImageReader::with_format(std::io::Cursor::new(png), image::ImageFormat::Png);
    let (w, h) = reader.into_dimensions().map_err(|e| e.to_string())?;
    if w == 0 || h == 0 || u64::from(w) * u64::from(h) > max_pixels() {
        return Err(format!(
            "JPEG/WebP/PDF export exceeds {} pixels; choose a smaller export scale",
            max_pixels()
        ));
    }
    let rgba = image::load_from_memory_with_format(png, image::ImageFormat::Png)
        .map_err(|e| e.to_string())?
        .into_rgba8();
    let mut bytes = Vec::new();
    match format {
        "webp" => {
            #[cfg(feature = "extra-raster-formats")]
            {
                image::codecs::webp::WebPEncoder::new_lossless(&mut bytes)
                    .write_image(&rgba, w, h, image::ExtendedColorType::Rgba8)
                    .map_err(|e| e.to_string())?;
                if !options.save_for_web {
                    bytes = tag_webp_srgb(
                        &bytes,
                        w,
                        h,
                        &profile,
                        !crate::native_accel::rgba8_is_fully_opaque(&rgba),
                    )?;
                }
            }
            #[cfg(not(feature = "extra-raster-formats"))]
            {
                let _ = (&rgba, w, h, &profile);
                return Err("WebP export is disabled in this kernel build".into());
            }
        }
        "jpeg" => {
            let [mr, mg, mb] = matte.unwrap_or([255, 255, 255]);
            let [mr, mg, mb] = if space == crate::color::ColorSpace::DisplayP3 {
                crate::export::convert_srgb8_to_display_p3([mr, mg, mb])
            } else {
                [mr, mg, mb]
            };
            let mut rgb: Vec<u8> = Vec::with_capacity(rgba.len() / 4 * 3);
            for p in rgba.chunks_exact(4) {
                let a = u32::from(p[3]);
                let inv = 255 - a;
                rgb.push(((u32::from(p[0]) * a + u32::from(mr) * inv + 127) / 255) as u8);
                rgb.push(((u32::from(p[1]) * a + u32::from(mg) * inv + 127) / 255) as u8);
                rgb.push(((u32::from(p[2]) * a + u32::from(mb) * inv + 127) / 255) as u8);
            }
            let quality = quality.unwrap_or(100);
            if quality == 100 && !options.progressive_jpeg {
                jpeg_roundtrip_flat_blocks(&mut rgb, w, h)?;
            }
            if options.progressive_jpeg {
                bytes = encode_progressive_jpeg(&rgb, w, h, quality)?;
            } else {
                image::codecs::jpeg::JpegEncoder::new_with_quality(&mut bytes, quality)
                    .encode(&rgb, w, h, image::ExtendedColorType::Rgb8)
                    .map_err(|e| e.to_string())?;
            }
            if !options.save_for_web {
                bytes = tag_jpeg_srgb(&bytes, &profile)?;
            }
        }
        "pdf" => return pdf(&rgba, w, h, scale, &profile),
        _ => unreachable!(),
    }
    Ok(bytes)
}

fn push_png_chunk(out: &mut Vec<u8>, chunk_type: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    out.extend_from_slice(chunk_type);
    out.extend_from_slice(data);
    out.extend_from_slice(&png_crc32(chunk_type, data).to_be_bytes());
}

fn reencode_png(png: &[u8], save_for_web: bool, interlace: bool) -> Result<Vec<u8>, String> {
    let mut decoder = png::Decoder::new(std::io::Cursor::new(png));
    decoder.set_transformations(png::Transformations::IDENTITY);
    let mut reader = decoder.read_info().map_err(|e| e.to_string())?;
    let info = reader.info().clone();
    let w = info.width as usize;
    let h = info.height as usize;
    if w == 0 || h == 0 || (w as u64) * (h as u64) > crate::export::max_pixels() {
        return Err("PNG dimensions exceed export bounds".into());
    }
    let Some(buf_size) = reader.output_buffer_size() else {
        return Err("PNG output buffer size overflow".into());
    };
    let mut pixels = vec![0u8; buf_size];
    let frame = reader.next_frame(&mut pixels).map_err(|e| e.to_string())?;
    let raw_pixels = &pixels[..frame.buffer_size()];
    if !interlace {
        let mut out = Vec::new();
        let mut clean = png::Info::with_size(info.width, info.height);
        clean.color_type = info.color_type;
        clean.bit_depth = info.bit_depth;
        if !save_for_web {
            clean.srgb = info.srgb;
            if clean.srgb.is_none() {
                clean.icc_profile = info.icc_profile.clone();
            }
            clean.pixel_dims = info.pixel_dims;
        }
        let mut encoder = png::Encoder::with_info(&mut out, clean).map_err(|e| e.to_string())?;
        encoder.set_compression(png::Compression::Fast);
        let mut writer = encoder.write_header().map_err(|e| e.to_string())?;
        if !save_for_web && let Some(cicp) = info.coding_independent_code_points {
            writer
                .write_chunk(
                    png::chunk::ChunkType(*b"cICP"),
                    &[
                        cicp.color_primaries,
                        cicp.transfer_function,
                        cicp.matrix_coefficients,
                        u8::from(cicp.is_video_full_range_image),
                    ],
                )
                .map_err(|e| e.to_string())?;
        }
        writer
            .write_image_data(raw_pixels)
            .map_err(|e| e.to_string())?;
        drop(writer);
        return Ok(out);
    }
    let samples = info.color_type.samples();
    let bit_depth = info.bit_depth as u8;
    if bit_depth != 8 && bit_depth != 16 {
        return Err("Interlaced PNG requires 8-bit or 16-bit channels".into());
    }
    let bpp = samples * usize::from(bit_depth / 8);
    let expected_len = w
        .checked_mul(h)
        .and_then(|n| n.checked_mul(bpp))
        .ok_or("PNG pixel size overflow")?;
    if raw_pixels.len() < expected_len {
        return Err("Truncated PNG pixel buffer".into());
    }
    const ADAM7: [(usize, usize, usize, usize); 7] = [
        (0, 0, 8, 8),
        (4, 0, 8, 8),
        (0, 4, 4, 8),
        (2, 0, 4, 4),
        (0, 2, 2, 4),
        (1, 0, 2, 2),
        (0, 1, 1, 2),
    ];
    let mut scanlines = Vec::with_capacity(expected_len + h * 2);
    for (x0, y0, dx, dy) in ADAM7 {
        if w <= x0 || h <= y0 {
            continue;
        }
        let pw = (w - x0).div_ceil(dx);
        let ph = (h - y0).div_ceil(dy);
        for py in 0..ph {
            let y = y0 + py * dy;
            scanlines.push(0u8); // Filter type 0 (None)
            let row_offset = y * w * bpp;
            for px in 0..pw {
                let x = x0 + px * dx;
                let at = row_offset + x * bpp;
                scanlines.extend_from_slice(&raw_pixels[at..at + bpp]);
            }
        }
    }
    let compressed = miniz_oxide::deflate::compress_to_vec_zlib(&scanlines, 6);
    let color_code = match info.color_type {
        png::ColorType::Grayscale => 0u8,
        png::ColorType::Rgb => 2u8,
        png::ColorType::Indexed => 3u8,
        png::ColorType::GrayscaleAlpha => 4u8,
        png::ColorType::Rgba => 6u8,
    };
    let mut out = Vec::with_capacity(compressed.len() + 128);
    out.extend_from_slice(b"\x89PNG\r\n\x1a\n");
    let mut ihdr = [0u8; 13];
    ihdr[0..4].copy_from_slice(&info.width.to_be_bytes());
    ihdr[4..8].copy_from_slice(&info.height.to_be_bytes());
    ihdr[8] = bit_depth;
    ihdr[9] = color_code;
    ihdr[10] = 0; // Deflate
    ihdr[11] = 0; // Adaptive filtering
    ihdr[12] = 1; // Adam7 interlace
    push_png_chunk(&mut out, b"IHDR", &ihdr);
    if !save_for_web {
        if let Some(intent) = info.srgb {
            push_png_chunk(&mut out, b"sRGB", &[intent as u8]);
        } else if let Some(icc) = &info.icc_profile {
            let mut iccp = Vec::with_capacity(icc.len() + 16);
            iccp.extend_from_slice(b"ICC Profile\0\0");
            iccp.extend_from_slice(&miniz_oxide::deflate::compress_to_vec_zlib(icc, 6));
            push_png_chunk(&mut out, b"iCCP", &iccp);
        }
        if let Some(cicp) = info.coding_independent_code_points {
            push_png_chunk(
                &mut out,
                b"cICP",
                &[
                    cicp.color_primaries,
                    cicp.transfer_function,
                    cicp.matrix_coefficients,
                    u8::from(cicp.is_video_full_range_image),
                ],
            );
        }
        if let Some(dims) = info.pixel_dims {
            let mut phys = [0u8; 9];
            phys[0..4].copy_from_slice(&dims.xppu.to_be_bytes());
            phys[4..8].copy_from_slice(&dims.yppu.to_be_bytes());
            phys[8] = match dims.unit {
                png::Unit::Meter => 1,
                png::Unit::Unspecified => 0,
            };
            push_png_chunk(&mut out, b"pHYs", &phys);
        }
    }
    for chunk in compressed.chunks(65536) {
        push_png_chunk(&mut out, b"IDAT", chunk);
    }
    push_png_chunk(&mut out, b"IEND", &[]);
    Ok(out)
}

/// sRGB when the PNG has an sRGB chunk or no cICP. Display P3 when cICP says
/// so. Other cICP values are refused instead of being labeled sRGB.
fn tagged_space(png: &[u8]) -> Result<crate::color::ColorSpace, String> {
    use crate::color::ColorSpace;
    let decoder = png::Decoder::new(std::io::Cursor::new(png));
    let reader = decoder.read_info().map_err(|e| e.to_string())?;
    let info = reader.info();
    if let Some(code) = info.coding_independent_code_points {
        return match (code.color_primaries, code.transfer_function) {
            (12, 13) => Ok(ColorSpace::DisplayP3),
            (1, 13) => Ok(ColorSpace::Srgb),
            _ => Err(COLOR_TAG_ERROR.into()),
        };
    }
    Ok(ColorSpace::Srgb)
}

/// Walk JPEG marker segments prior to SOS/EOI and check whether an APP2
/// segment already carries `ICC_PROFILE\0`. Avoids false positives on entropy-
/// coded scan bytes.
fn jpeg_has_icc_app2(jpeg: &[u8]) -> bool {
    let mut at = 2;
    while at + 1 < jpeg.len() {
        if jpeg[at] != 0xFF {
            return false;
        }
        while at < jpeg.len() && jpeg[at] == 0xFF {
            at += 1;
        }
        if at >= jpeg.len() {
            return false;
        }
        let marker = jpeg[at];
        at += 1;
        if marker == 0xD9 || marker == 0xDA {
            return false;
        }
        if marker == 0x01 || (0xD0..=0xD8).contains(&marker) {
            continue;
        }
        if at + 2 > jpeg.len() {
            return false;
        }
        let len = u16::from_be_bytes([jpeg[at], jpeg[at + 1]]) as usize;
        if len < 2 || at + len > jpeg.len() {
            return false;
        }
        let payload = &jpeg[at + 2..at + len];
        if marker == 0xE2 && payload.starts_with(b"ICC_PROFILE\0") {
            return true;
        }
        at += len;
    }
    false
}

/// Insert an APP2 ICC profile after a leading JFIF APP0, otherwise immediately
/// after SOI. A file that already carries an APP2 `ICC_PROFILE` is left unchanged.
fn tag_jpeg_srgb(jpeg: &[u8], icc: &[u8]) -> Result<Vec<u8>, String> {
    if jpeg.len() < 4 || jpeg[0] != 0xFF || jpeg[1] != 0xD8 {
        return Err("Expected JPEG".into());
    }
    if icc.is_empty() || icc.len() > 65519 {
        return Err("sRGB ICC profile is empty or does not fit in one JPEG segment".into());
    }
    if jpeg_has_icc_app2(jpeg) {
        return Ok(jpeg.to_vec());
    }
    let mut at = 2;
    if jpeg.len() >= 6 && jpeg[2] == 0xFF && jpeg[3] == 0xE0 {
        let len = u16::from_be_bytes([jpeg[4], jpeg[5]]) as usize;
        if len >= 2 && 4 + len <= jpeg.len() {
            at = 4 + len;
        }
    }
    let segment_len = 16 + icc.len();
    let mut segment = Vec::with_capacity(2 + segment_len);
    segment.extend_from_slice(&[0xFF, 0xE2]);
    segment.extend_from_slice(&(segment_len as u16).to_be_bytes());
    segment.extend_from_slice(b"ICC_PROFILE\0");
    segment.extend_from_slice(&[1, 1]);
    segment.extend_from_slice(icc);
    let mut out = Vec::with_capacity(jpeg.len() + segment.len());
    out.extend_from_slice(&jpeg[..at]);
    out.extend_from_slice(&segment);
    out.extend_from_slice(&jpeg[at..]);
    Ok(out)
}

#[cfg(feature = "extra-raster-formats")]
fn push_riff_chunk(out: &mut Vec<u8>, tag: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(tag);
    out.extend_from_slice(&(data.len() as u32).to_le_bytes());
    out.extend_from_slice(data);
    if data.len() % 2 == 1 {
        out.push(0);
    }
}

#[cfg(all(test, feature = "extra-raster-formats"))]
fn riff_chunk(tag: &[u8; 4], data: &[u8]) -> Vec<u8> {
    let mut chunk = Vec::with_capacity(8 + data.len() + data.len() % 2);
    push_riff_chunk(&mut chunk, tag, data);
    chunk
}

/// Wrap a simple VP8/VP8L file as VP8X + ICCP, or set the ICC flag on an
/// existing VP8X chunk. Canvas size is the encoded image size.
#[cfg(feature = "extra-raster-formats")]
fn tag_webp_srgb(
    webp: &[u8],
    width: u32,
    height: u32,
    icc: &[u8],
    alpha: bool,
) -> Result<Vec<u8>, String> {
    if webp.len() < 12 || &webp[..4] != b"RIFF" || &webp[8..12] != b"WEBP" {
        return Err("Expected WebP".into());
    }
    let side = crate::capacity::export_max_side().min(16_777_216);
    if !(1..=side).contains(&width) || !(1..=side).contains(&height) {
        return Err("WebP canvas is outside the 24-bit size".into());
    }
    let mut chunks = Vec::new();
    let mut at = 12;
    while at + 8 <= webp.len() {
        let tag: [u8; 4] = webp[at..at + 4].try_into().unwrap();
        let size = u32::from_le_bytes(webp[at + 4..at + 8].try_into().unwrap()) as usize;
        let end = at + 8 + size;
        if end > webp.len() {
            return Err("Truncated WebP chunk".into());
        }
        chunks.push((tag, &webp[at + 8..end]));
        at = end + (size % 2);
    }
    if chunks.iter().any(|(tag, _)| tag == b"ICCP") {
        return Ok(webp.to_vec());
    }
    let mut flags = if alpha { 0x30 } else { 0x20 };
    let mut out = Vec::with_capacity(webp.len() + icc.len() + icc.len() % 2 + 36);
    out.extend_from_slice(b"RIFF\0\0\0\0WEBP");
    if let Some(index) = chunks.iter().position(|(tag, _)| tag == b"VP8X") {
        let existing = chunks[index].1;
        if existing.is_empty() {
            return Err("VP8X chunk is empty".into());
        }
        flags |= existing[0];
        out.extend_from_slice(b"VP8X");
        out.extend_from_slice(&(existing.len() as u32).to_le_bytes());
        out.push(flags);
        out.extend_from_slice(&existing[1..]);
        if existing.len() % 2 == 1 {
            out.push(0);
        }
        push_riff_chunk(&mut out, b"ICCP", icc);
        for (i, (tag, data)) in chunks.iter().enumerate() {
            if i != index {
                push_riff_chunk(&mut out, tag, data);
            }
        }
    } else {
        let mut canvas = [0_u8; 10];
        canvas[0] = flags;
        let width_m1 = width - 1;
        let height_m1 = height - 1;
        canvas[4] = width_m1 as u8;
        canvas[5] = (width_m1 >> 8) as u8;
        canvas[6] = (width_m1 >> 16) as u8;
        canvas[7] = height_m1 as u8;
        canvas[8] = (height_m1 >> 8) as u8;
        canvas[9] = (height_m1 >> 16) as u8;
        push_riff_chunk(&mut out, b"VP8X", &canvas);
        push_riff_chunk(&mut out, b"ICCP", icc);
        for (tag, data) in &chunks {
            push_riff_chunk(&mut out, tag, data);
        }
    }
    let riff_size = (out.len() - 8) as u32;
    out[4..8].copy_from_slice(&riff_size.to_le_bytes());
    Ok(out)
}

/// Straight 8-bit RGBA, or 16-bit RGBA quantized to 8-bit. No color transform:
/// the samples are already in the space `tagged_space` reported.
fn png_straight_rgba8(png: &[u8], label: &str) -> Result<(u32, u32, Vec<u8>), String> {
    let mut decoder = png::Decoder::new(std::io::Cursor::new(png));
    decoder.set_transformations(png::Transformations::IDENTITY);
    let mut reader = decoder.read_info().map_err(|e| e.to_string())?;
    let (width, height, color_type, bit_depth, interlaced) = {
        let info = reader.info();
        (
            info.width,
            info.height,
            info.color_type,
            info.bit_depth,
            info.interlaced,
        )
    };
    if interlaced {
        return Err(format!("{label} export expects a non-interlaced PNG"));
    }
    if width == 0 || height == 0 || u64::from(width) * u64::from(height) > max_pixels() {
        return Err(format!(
            "{label} export exceeds {} pixels; choose a smaller export scale",
            max_pixels()
        ));
    }
    let size = reader
        .output_buffer_size()
        .ok_or("PNG frame has no output buffer")?;
    let mut buffer = vec![0; size];
    let frame = reader.next_frame(&mut buffer).map_err(|e| e.to_string())?;
    buffer.truncate(frame.buffer_size());
    let rgba = match (color_type, bit_depth) {
        (png::ColorType::Rgba, png::BitDepth::Eight) => buffer,
        (png::ColorType::Rgba, png::BitDepth::Sixteen) => quantize_be_u16(&buffer)?,
        _ => {
            return Err(format!(
                "{label} export expects 8-bit or 16-bit straight RGBA PNG samples"
            ));
        }
    };
    if rgba.len() as u64 != u64::from(width) * u64::from(height) * 4 {
        return Err(format!(
            "{label} RGBA sample count differs from PNG dimensions"
        ));
    }
    Ok((width, height, rgba))
}

/// Round a big-endian 16-bit sample to 8-bit: `(v * 255 + 32767) / 65535`.
/// Alpha is coverage and uses the same integer map, not a transfer curve.
fn quantize_be_u16(samples: &[u8]) -> Result<Vec<u8>, String> {
    if !samples.len().is_multiple_of(2) {
        return Err("Truncated 16-bit PNG samples".into());
    }
    let mut out = Vec::with_capacity(samples.len() / 2);
    for pair in samples.as_chunks::<2>().0 {
        let value = u16::from_be_bytes(*pair);
        out.push(((u32::from(value) * 255 + 32767) / 65535) as u8);
    }
    Ok(out)
}

fn tiff_dpi_rational(scale: f64) -> (u32, u32) {
    let mut num = (72. * scale * 1000.).round().clamp(1., u32::MAX as f64) as u32;
    let mut den = 1000u32;
    let (mut a, mut b) = (num, den);
    while b != 0 {
        let r = a % b;
        a = b;
        b = r;
    }
    if a > 1 {
        num /= a;
        den /= a;
    }
    (num, den)
}

/// Classic TIFF (not BigTIFF): big-endian `MM 00 2A`, one strip, Compression 1,
/// Photometric RGB, SamplesPerPixel 4, ExtraSamples 2 (unassociated alpha),
/// 8 bits, and an RGB ICC profile (tag 34675).
fn encode_baseline_tiff(
    rgba: &[u8],
    width: u32,
    height: u32,
    scale: f64,
    icc: &[u8],
) -> Result<Vec<u8>, String> {
    if icc.len() < 128 || &icc[36..40] != b"acsp" || &icc[16..20] != b"RGB " {
        return Err("TIFF ICC profile is missing or not an RGB profile".into());
    }
    if icc.len() > 8 * 1024 * 1024 {
        return Err("TIFF ICC profile is too large".into());
    }
    let pixel_count = u64::from(width)
        .checked_mul(u64::from(height))
        .ok_or("TIFF dimensions overflow")?;
    if pixel_count == 0 || pixel_count > max_pixels() || pixel_count * 4 != rgba.len() as u64 {
        return Err("TIFF RGBA buffer does not match dimensions".into());
    }
    let mut bits_per_sample = Vec::with_capacity(8);
    for _ in 0..4 {
        bits_per_sample.extend_from_slice(&8u16.to_be_bytes());
    }
    let (dpi_num, dpi_den) = tiff_dpi_rational(scale);
    let mut resolution = [0u8; 8];
    resolution[..4].copy_from_slice(&dpi_num.to_be_bytes());
    resolution[4..].copy_from_slice(&dpi_den.to_be_bytes());

    const ENTRIES: usize = 17;
    let ifd_bytes = 2 + ENTRIES * 12 + 4;
    let mut cursor = 8 + ifd_bytes;
    if cursor % 2 == 1 {
        cursor += 1;
    }
    let bits_at = cursor;
    cursor += bits_per_sample.len();
    let x_at = cursor;
    cursor += resolution.len();
    let y_at = cursor;
    cursor += resolution.len();
    if cursor % 2 == 1 {
        cursor += 1;
    }
    let icc_at = cursor;
    cursor += icc.len();
    if cursor % 2 == 1 {
        cursor += 1;
    }
    let strip_at = cursor;
    let end = cursor
        .checked_add(rgba.len())
        .ok_or("TIFF layout overflow")?;
    if strip_at > u32::MAX as usize || icc.len() > u32::MAX as usize {
        return Err("TIFF layout exceeds classic 32-bit offsets".into());
    }

    let short = |tag: u16, value: u16| -> [u8; 12] {
        let mut entry = [0u8; 12];
        entry[0..2].copy_from_slice(&tag.to_be_bytes());
        entry[2..4].copy_from_slice(&3u16.to_be_bytes());
        entry[4..8].copy_from_slice(&1u32.to_be_bytes());
        entry[8..10].copy_from_slice(&value.to_be_bytes());
        entry
    };
    let long = |tag: u16, value: u32| -> [u8; 12] {
        let mut entry = [0u8; 12];
        entry[0..2].copy_from_slice(&tag.to_be_bytes());
        entry[2..4].copy_from_slice(&4u16.to_be_bytes());
        entry[4..8].copy_from_slice(&1u32.to_be_bytes());
        entry[8..12].copy_from_slice(&value.to_be_bytes());
        entry
    };
    let pointed = |tag: u16, kind: u16, count: u32, at: usize| -> [u8; 12] {
        let mut entry = [0u8; 12];
        entry[0..2].copy_from_slice(&tag.to_be_bytes());
        entry[2..4].copy_from_slice(&kind.to_be_bytes());
        entry[4..8].copy_from_slice(&count.to_be_bytes());
        entry[8..12].copy_from_slice(&(at as u32).to_be_bytes());
        entry
    };
    let entries = [
        long(256, width),
        long(257, height),
        pointed(258, 3, 4, bits_at),
        short(259, 1),
        short(262, 2),
        long(273, strip_at as u32),
        short(274, 1),
        short(277, 4),
        long(278, height),
        long(279, rgba.len() as u32),
        pointed(282, 5, 1, x_at),
        pointed(283, 5, 1, y_at),
        short(284, 1),
        short(296, 2),
        short(338, 2),
        short(339, 1),
        pointed(34675, 7, icc.len() as u32, icc_at),
    ];
    let mut previous = 0u16;
    for entry in &entries {
        let tag = u16::from_be_bytes([entry[0], entry[1]]);
        if tag <= previous {
            return Err("TIFF tags must be sorted".into());
        }
        previous = tag;
    }

    let mut out = Vec::with_capacity(end);
    out.extend_from_slice(b"MM\x00\x2A");
    out.extend_from_slice(&8u32.to_be_bytes());
    out.extend_from_slice(&(ENTRIES as u16).to_be_bytes());
    for entry in entries {
        out.extend_from_slice(&entry);
    }
    out.extend_from_slice(&0u32.to_be_bytes());
    if out.len() != 8 + ifd_bytes {
        return Err("TIFF IFD size changed".into());
    }
    out.resize(bits_at, 0);
    out.extend_from_slice(&bits_per_sample);
    out.extend_from_slice(&resolution);
    out.extend_from_slice(&resolution);
    out.resize(icc_at, 0);
    out.extend_from_slice(icc);
    out.resize(strip_at, 0);
    out.extend_from_slice(rgba);
    if out.len() != end || &out[..4] != b"MM\x00\x2A" {
        return Err("TIFF file layout was not written".into());
    }
    Ok(out)
}

fn pdf(
    rgba: &[u8],
    width: u32,
    height: u32,
    scale: f64,
    profile: &[u8],
) -> Result<Vec<u8>, String> {
    let pixels = rgba.len() / 4;
    let mut rgb: Vec<u8> = Vec::with_capacity(pixels * 3);
    let mut alpha: Vec<u8> = Vec::with_capacity(pixels);
    for p in rgba.chunks_exact(4) {
        rgb.extend_from_slice(&p[..3]);
        alpha.push(p[3]);
    }
    let w = f64::from(width) / scale;
    let h = f64::from(height) / scale;
    // PDF 1.4 page dimensions are bounded in default user-space units.
    if w > 14400. || h > 14400. {
        return Err("PDF page exceeds 14400 points".into());
    }
    let stream = |dictionary: String, data: Vec<u8>| {
        let mut object =
            format!("<< {dictionary} /Length {} >>\nstream\n", data.len()).into_bytes();
        object.extend(data);
        object.extend_from_slice(b"\nendstream");
        object
    };
    let icc = crate::export::pdf_icc_based_object(profile)?;
    let objects = vec![
        b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>".to_vec(),
        format!("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {w} {h}] /Resources << /ColorSpace << /DefaultRGB [/ICCBased 7 0 R] >> /XObject << /Im0 5 0 R >> >> /Contents 4 0 R >>").into_bytes(),
        stream(String::new(), format!("q {w} 0 0 {h} 0 0 cm /Im0 Do Q").into_bytes()),
        stream(format!("/Type /XObject /Subtype /Image /Width {width} /Height {height} /ColorSpace [/ICCBased 7 0 R] /BitsPerComponent 8 /Interpolate false /SMask 6 0 R /Filter /FlateDecode"), miniz_oxide::deflate::compress_to_vec_zlib(&rgb, 6)),
        stream(format!("/Type /XObject /Subtype /Image /Width {width} /Height {height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Interpolate false /Filter /FlateDecode"), miniz_oxide::deflate::compress_to_vec_zlib(&alpha, 6)),
        icc,
    ];
    let mut output = b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n".to_vec();
    let mut offsets = vec![0];
    for (index, object) in objects.into_iter().enumerate() {
        offsets.push(output.len());
        output.extend_from_slice(format!("{} 0 obj\n", index + 1).as_bytes());
        output.extend(object);
        output.extend_from_slice(b"\nendobj\n");
    }
    let xref = output.len();
    output
        .extend_from_slice(format!("xref\n0 {}\n0000000000 65535 f \n", offsets.len()).as_bytes());
    for offset in offsets.iter().skip(1) {
        output.extend_from_slice(format!("{offset:010} 00000 n \n").as_bytes());
    }
    output.extend_from_slice(
        format!(
            "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
            offsets.len()
        )
        .as_bytes(),
    );
    Ok(output)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use image::ImageEncoder;
    #[test]
    fn encoders_preserve_dimensions_alpha_and_pdf_physical_size() {
        let pixels = vec![255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 0, 0, 20, 30, 40, 255];
        let mut png = Vec::new();
        image::codecs::png::PngEncoder::new(&mut png)
            .write_image(&pixels, 2, 2, image::ExtendedColorType::Rgba8)
            .unwrap();
        let webp = transcode(&png, "webp", 2.);
        if cfg!(feature = "extra-raster-formats") {
            let bytes = webp.unwrap();
            assert_eq!(
                image::load_from_memory(&bytes).unwrap().to_rgba8().as_raw(),
                &pixels
            );
            assert!(bytes.windows(4).any(|window| window == b"VP8X"));
            assert!(bytes.windows(4).any(|window| window == b"ICCP"));
        } else {
            assert_eq!(
                webp.unwrap_err(),
                "WebP export is disabled in this kernel build"
            );
        }
        let jpeg_bytes = transcode(&png, "jpeg", 2.).unwrap();
        assert!(
            jpeg_bytes
                .windows(12)
                .any(|window| window == b"ICC_PROFILE\0")
        );
        let jpeg = image::load_from_memory(&jpeg_bytes).unwrap().to_rgb8();
        assert_eq!(jpeg.dimensions(), (2, 2));
        assert!(
            jpeg.get_pixel(0, 1).0.iter().all(|&c| c >= 250),
            "transparent JPEG pixel becomes white"
        );
        let pdf = transcode(&png, "pdf", 2.).unwrap();
        assert!(pdf.starts_with(b"%PDF-1.4"));
        let text = String::from_utf8_lossy(&pdf);
        assert!(text.contains("/MediaBox [0 0 1 1]"));
        assert!(text.contains("/SMask 6 0 R"));
        assert!(text.contains("/DefaultRGB [/ICCBased 7 0 R]"));
        assert!(text.contains("/N 3 /Alternate /DeviceRGB"));
        assert!(transcode(&png, "jpeg", f64::NAN).is_err());
        assert!(transcode(&png, "fig", 1.).is_err());
        assert!(transcode(b"bad", "pdf", 1.).is_err());
    }

    #[test]
    fn tiff_is_big_endian_uncompressed_rgba_and_round_trips_exact_pixels() {
        let mut pixels = vec![0u8; 120 * 90 * 4];
        for (index, pixel) in pixels.chunks_exact_mut(4).enumerate() {
            pixel[0] = (index % 251) as u8;
            pixel[1] = ((index / 3) % 251) as u8;
            pixel[2] = ((index / 7) % 251) as u8;
            pixel[3] = if index % 11 == 0 { 0 } else { 200 };
        }
        let png = crate::export::encode_rgba(120, 90, &pixels).unwrap();
        assert!(png.windows(4).any(|window| window == b"sRGB"));
        assert!(png.starts_with(b"\x89PNG\r\n\x1a\n"));
        let tiff = transcode(&png, "tiff", 1.).unwrap();
        assert_eq!(&tiff[..4], b"MM\x00\x2A");
        assert!(!tiff.starts_with(b"\x89PNG"));
        assert_ne!(tiff, png);
        let profile = crate::export::srgb_icc_profile().unwrap();
        assert_tiff_contract(&tiff, 120, 90, &pixels, &profile, (72, 1));
        let decoded = decode_tiff_crate(&tiff);
        assert_eq!(decoded, (120, 90, pixels));
        assert!(
            transcode(&tiff, "tiff", 1.).is_err(),
            "TIFF bytes are not a PNG"
        );
        assert!(
            transcode(&png, "eps", 1.)
                .unwrap_err()
                .contains("Unsupported")
        );
        if let Ok(path) = std::env::var("TIFF_FIXTURE") {
            std::fs::write(path, &tiff).unwrap();
        }
    }

    #[test]
    fn tiff_keeps_display_p3_samples_and_refuses_linear_and_sixteen_bit_mislabel() {
        let source = [10u8, 20, 30, 128, 255, 0, 0, 255];
        let png =
            crate::export::encode_tagged_rgba(2, 1, &source, crate::color::ColorSpace::DisplayP3)
                .unwrap();
        assert!(
            !png.windows(8)
                .any(|window| window == [0, 0, 0, 1, b's', b'R', b'G', b'B'])
        );
        let expected = png_samples(&png);
        assert_ne!(expected, source);
        let tiff = transcode(&png, "tiff", 2.).unwrap();
        let profile = crate::export::display_p3_icc_profile().unwrap();
        assert_tiff_contract(&tiff, 2, 1, &expected, &profile, (144, 1));
        assert_eq!(decode_tiff_crate(&tiff).2, expected);
        assert!(
            !tiff
                .windows(profile.len())
                .any(|window| { window == crate::export::srgb_icc_profile().unwrap().as_slice() })
        );

        let linear = crate::export::encode_color_png(
            1,
            1,
            &[crate::blend::Pixel::rgba(0.5, 0.25, 0.125, 1.)],
            crate::color::ColorSettings::default(),
            crate::color::ColorOutput {
                space: crate::color::ColorSpace::LinearSrgb,
                tone_map: crate::color::ToneMap::Clip,
            },
        )
        .unwrap();
        let rejected = transcode(&linear, "tiff", 1.).unwrap_err();
        assert!(
            rejected.contains("sRGB") || rejected.contains("Display P3"),
            "{rejected}"
        );
        assert!(!rejected.contains("MM"));

        let wide = crate::export::encode_color_png(
            1,
            1,
            &[crate::blend::Pixel::rgba(0.5, 0.25, 0.125, 0.5)],
            crate::color::ColorSettings::default(),
            crate::color::ColorOutput::default(),
        )
        .unwrap();
        let raw = png_samples_raw(&wide);
        assert_eq!(raw.len(), 8, "16-bit RGBA is four big-endian channels");
        let mut quantized = Vec::new();
        for pair in raw.chunks_exact(2) {
            let value = u16::from_be_bytes([pair[0], pair[1]]);
            quantized.push(((u32::from(value) * 255 + 32767) / 65535) as u8);
        }
        let tiff = transcode(&wide, "tiff", 1.).unwrap();
        assert_eq!(&tiff[..4], b"MM\x00\x2A");
        assert_tiff_contract(
            &tiff,
            1,
            1,
            &quantized,
            &crate::export::srgb_icc_profile().unwrap(),
            (72, 1),
        );
        assert_eq!(decode_tiff_crate(&tiff).2, quantized);
        assert_ne!(quantized.len(), raw.len());
    }

    fn png_samples(png: &[u8]) -> Vec<u8> {
        let samples = png_samples_raw(png);
        assert_eq!(samples.len() % 4, 0);
        samples
    }

    pub(crate) fn png_samples_raw(png: &[u8]) -> Vec<u8> {
        let mut decoder = png::Decoder::new(std::io::Cursor::new(png));
        decoder.set_transformations(png::Transformations::IDENTITY);
        let mut reader = decoder.read_info().unwrap();
        let mut buffer = vec![0; reader.output_buffer_size().unwrap()];
        let frame = reader.next_frame(&mut buffer).unwrap();
        buffer.truncate(frame.buffer_size());
        buffer
    }

    fn assert_tiff_contract(
        bytes: &[u8],
        width: u32,
        height: u32,
        pixels: &[u8],
        icc: &[u8],
        dpi: (u32, u32),
    ) {
        assert_eq!(&bytes[..4], b"MM\x00\x2A");
        let ifd = u32::from_be_bytes(bytes[4..8].try_into().unwrap()) as usize;
        let count = u16::from_be_bytes(bytes[ifd..ifd + 2].try_into().unwrap()) as usize;
        let mut tags = std::collections::BTreeMap::new();
        let mut previous = 0u16;
        for index in 0..count {
            let at = ifd + 2 + index * 12;
            let tag = u16::from_be_bytes(bytes[at..at + 2].try_into().unwrap());
            assert!(tag > previous, "IFD tags are sorted");
            previous = tag;
            let kind = u16::from_be_bytes(bytes[at + 2..at + 4].try_into().unwrap());
            let n = u32::from_be_bytes(bytes[at + 4..at + 8].try_into().unwrap());
            let raw = bytes[at + 8..at + 12].to_vec();
            tags.insert(tag, (kind, n, raw));
        }
        assert_eq!(
            u32::from_be_bytes(
                bytes[ifd + 2 + count * 12..ifd + 6 + count * 12]
                    .try_into()
                    .unwrap()
            ),
            0
        );
        let value = |tag: u16| -> Vec<u8> {
            let (kind, n, raw) = &tags[&tag];
            let unit = match *kind {
                3 => 2,
                4 => 4,
                5 => 8,
                7 => 1,
                other => panic!("tag {tag} type {other}"),
            };
            let len = unit * *n as usize;
            if len <= 4 {
                raw[..len].to_vec()
            } else {
                let offset = u32::from_be_bytes(raw.as_slice().try_into().unwrap()) as usize;
                bytes[offset..offset + len].to_vec()
            }
        };
        let short = |tag: u16| u16::from_be_bytes(value(tag).as_slice().try_into().unwrap());
        let long = |tag: u16| u32::from_be_bytes(value(tag).as_slice().try_into().unwrap());
        assert_eq!(long(256), width);
        assert_eq!(long(257), height);
        assert_eq!(value(258), [0, 8, 0, 8, 0, 8, 0, 8]);
        assert_eq!(short(259), 1, "uncompressed");
        assert_eq!(short(262), 2, "RGB");
        assert_eq!(short(274), 1, "top-left");
        assert_eq!(short(277), 4);
        assert_eq!(long(278), height);
        assert_eq!(long(279), pixels.len() as u32);
        assert_eq!(short(284), 1, "chunky");
        assert_eq!(short(296), 2, "inch");
        assert_eq!(short(338), 2, "unassociated alpha");
        assert_eq!(short(339), 1, "unsigned integer");
        assert_eq!(
            value(282),
            dpi.0
                .to_be_bytes()
                .into_iter()
                .chain(dpi.1.to_be_bytes())
                .collect::<Vec<_>>()
        );
        assert_eq!(value(283), value(282));
        assert_eq!(value(34675), icc);
        let strip = long(273) as usize;
        assert_eq!(&bytes[strip..strip + pixels.len()], pixels);
    }

    fn decode_tiff_crate(bytes: &[u8]) -> (u32, u32, Vec<u8>) {
        let mut decoder = tiff::decoder::Decoder::new(std::io::Cursor::new(bytes)).unwrap();
        let (width, height) = decoder.dimensions().unwrap();
        assert_eq!(decoder.colortype().unwrap(), tiff::ColorType::RGBA(8));
        match decoder.read_image().unwrap() {
            tiff::decoder::DecodingResult::U8(samples) => (width, height, samples),
            _ => panic!("TIFF decoder did not return 8-bit samples"),
        }
    }

    #[test]
    fn jpeg_quality_controls_compression_and_fails_closed_out_of_range() {
        let mut png = Vec::new();
        let mut pixels = Vec::with_capacity(32 * 32 * 4);
        for y in 0..32u8 {
            for x in 0..32u8 {
                pixels.extend_from_slice(&[
                    x.wrapping_mul(7),
                    y.wrapping_mul(11),
                    (x ^ y).wrapping_mul(5),
                    255,
                ]);
            }
        }
        image::codecs::png::PngEncoder::new(&mut png)
            .write_image(&pixels, 32, 32, image::ExtendedColorType::Rgba8)
            .unwrap();
        let q100 = transcode_with_quality(&png, "jpeg", 1.0, Some(100)).unwrap();
        let q55 = transcode_with_quality(&png, "jpeg", 1.0, Some(55)).unwrap();
        assert_eq!(q100, transcode(&png, "jpeg", 1.0).unwrap());
        assert!(
            q55.len() < q100.len(),
            "q55 ({}) < q100 ({})",
            q55.len(),
            q100.len()
        );
        assert!(q55.windows(11).any(|w| w == b"ICC_PROFILE"));
        assert!(transcode_with_quality(&png, "jpeg", 1.0, Some(0)).is_err());
        assert!(transcode_with_quality(&png, "jpeg", 1.0, Some(101)).is_err());
    }

    #[cfg(feature = "extra-raster-formats")]
    #[test]
    fn webp_icc_detection_parses_riff_chunks_not_raw_payload_bytes_2660() {
        // Synthetic RIFF/WEBP whose VP8L payload happens to contain the ASCII bytes "ICCP".
        let vp8l_payload = b"\x2f\x00\x00\x00ICCP\x00\x00";
        let vp8l = riff_chunk(b"VP8L", vp8l_payload);
        let mut webp = b"RIFF".to_vec();
        webp.extend_from_slice(&((vp8l.len() + 4) as u32).to_le_bytes());
        webp.extend_from_slice(b"WEBP");
        webp.extend_from_slice(&vp8l);

        let icc = crate::export::srgb_icc_profile().unwrap();
        let tagged = tag_webp_srgb(&webp, 4, 4, &icc, false).unwrap();
        assert_ne!(
            tagged, webp,
            "must not skip ICCP injection due to 'ICCP' inside VP8L bytes"
        );
        // Verify real RIFF chunks contain VP8X and ICCP at chunk header positions.
        let mut tags = Vec::new();
        let mut at = 12;
        while at + 8 <= tagged.len() {
            let tag: [u8; 4] = tagged[at..at + 4].try_into().unwrap();
            let size = u32::from_le_bytes(tagged[at + 4..at + 8].try_into().unwrap()) as usize;
            tags.push(tag);
            at += 8 + size + (size % 2);
        }
        assert_eq!(tags, vec![*b"VP8X", *b"ICCP", *b"VP8L"]);
        // Re-tagging an already-tagged WebP leaves it unchanged.
        assert_eq!(tag_webp_srgb(&tagged, 4, 4, &icc, false).unwrap(), tagged);
    }

    #[test]
    fn jpeg_icc_detection_walks_app2_markers_not_scan_data_2660() {
        // Minimal JPEG with SOI + SOS whose entropy scan data contains "ICC_PROFILE\0".
        let mut jpeg = vec![0xFF, 0xD8, 0xFF, 0xDA, 0x00, 0x04, 0x00, 0x00];
        jpeg.extend_from_slice(b"ICC_PROFILE\0payload");
        jpeg.extend_from_slice(&[0xFF, 0xD9]);
        let icc = crate::export::srgb_icc_profile().unwrap();
        let tagged = tag_jpeg_srgb(&jpeg, &icc).unwrap();
        assert_ne!(
            tagged, jpeg,
            "must not skip APP2 injection due to scan bytes"
        );
        assert!(jpeg_has_icc_app2(&tagged));
        assert_eq!(tag_jpeg_srgb(&tagged, &icc).unwrap(), tagged);
    }

    #[test]
    fn tiff_dpi_scales_with_export_scale_2660() {
        let png = crate::export::encode_rgba(2, 2, &[255; 16]).unwrap();
        let profile = crate::export::srgb_icc_profile().unwrap();
        for (scale, expected) in [
            (1.0, (72, 1)),
            (1.5, (108, 1)),
            (2.0, (144, 1)),
            (3.0, (216, 1)),
        ] {
            let tiff = transcode(&png, "tiff", scale).unwrap();
            assert_tiff_contract(&tiff, 2, 2, &[255; 16], &profile, expected);
        }
    }

    #[test]
    fn jpeg_matte_color_defaults_to_white_and_composites_custom_matte_over_alpha() {
        let pixels = vec![
            255, 0, 0, 255, // opaque red
            0, 0, 0, 0, // fully transparent -> matte
            0, 255, 0, 128, // 50% green over matte
            10, 20, 30, 255,
        ];
        let mut png = Vec::new();
        image::codecs::png::PngEncoder::new(&mut png)
            .write_image(&pixels, 2, 2, image::ExtendedColorType::Rgba8)
            .unwrap();

        let default_jpeg = transcode(&png, "jpeg", 1.0).unwrap();
        let white_matte =
            transcode_with_options(&png, "jpeg", 1.0, Some(100), Some([255, 255, 255])).unwrap();
        assert_eq!(
            default_jpeg, white_matte,
            "default matte must remain byte-identical white"
        );

        let dark_matte =
            transcode_with_options(&png, "jpeg", 1.0, Some(100), Some([16, 24, 180])).unwrap();
        assert!(dark_matte.windows(12).any(|w| w == b"ICC_PROFILE\0"));
        let decoded = image::load_from_memory(&dark_matte).unwrap().to_rgb8();
        let transparent_pixel = decoded.get_pixel(1, 0).0;
        assert!(
            transparent_pixel[0] < 40 && transparent_pixel[1] < 50 && transparent_pixel[2] > 150,
            "transparent pixel should match dark blue matte, got {transparent_pixel:?}"
        );
        let opaque_red = decoded.get_pixel(0, 0).0;
        assert!(
            opaque_red[0] > 230 && opaque_red[1] < 30 && opaque_red[2] < 30,
            "opaque pixel should remain unaffected by matte, got {opaque_red:?}"
        );
    }

    #[test]
    fn display_p3_jpeg_matte_converts_srgb_before_compositing_5942() {
        let expected = crate::export::convert_srgb8_to_display_p3([255, 0, 0]);
        assert_eq!(expected, [234, 51, 35]);
        let (width, height) = (16u32, 16u32);
        let mut pixels = Vec::with_capacity((width * height * 4) as usize);
        for _ in 0..height {
            for x in 0..width {
                pixels.extend_from_slice(&[255, 0, 0, if x < 8 { 255 } else { 128 }]);
            }
        }
        let p3_png = crate::export::encode_tagged_rgba(
            width,
            height,
            &pixels,
            crate::color::ColorSpace::DisplayP3,
        )
        .unwrap();
        let jpeg =
            transcode_with_options(&p3_png, "jpeg", 1.0, Some(100), Some([255, 0, 0])).unwrap();
        let decoded = image::load_from_memory(&jpeg).unwrap().to_rgb8();
        assert_eq!(
            decoded.get_pixel(2, 2).0,
            expected,
            "opaque #ff0000 should decode to the converted P3 bytes"
        );
        assert_eq!(
            decoded.get_pixel(12, 2).0,
            expected,
            "50% foreground over #ff0000 matte must have no seam in P3"
        );
        // The sRGB encode path keeps its raw matte and authored bytes unchanged.
        let srgb_png = crate::export::encode_rgba(width, height, &pixels).unwrap();
        let srgb_jpeg =
            transcode_with_options(&srgb_png, "jpeg", 1.0, Some(100), Some([255, 0, 0])).unwrap();
        let srgb_decoded = image::load_from_memory(&srgb_jpeg).unwrap().to_rgb8();
        let srgb_opaque = srgb_decoded.get_pixel(2, 2).0;
        let srgb_blended = srgb_decoded.get_pixel(12, 2).0;
        assert_eq!(srgb_blended, srgb_opaque);
        assert!(
            srgb_opaque[0] > 250 && srgb_opaque[1] < 5 && srgb_opaque[2] < 5,
            "sRGB matte must stay raw #ff0000, got {srgb_opaque:?}"
        );
    }
}

#[cfg(test)]
mod jpeg_roundtrip_tests {
    use super::*;
    use image::ImageEncoder;

    fn png(width: u32, height: u32, rgba: &[u8]) -> Vec<u8> {
        let mut png = Vec::new();
        image::codecs::png::PngEncoder::new(&mut png)
            .write_image(rgba, width, height, image::ExtendedColorType::Rgba8)
            .unwrap();
        png
    }

    fn solid_rgba(rgb: [u8; 3], width: u32, height: u32) -> Vec<u8> {
        (0..width * height)
            .flat_map(|_| [rgb[0], rgb[1], rgb[2], 255])
            .collect()
    }

    fn decode(bytes: &[u8]) -> image::RgbImage {
        image::load_from_memory(bytes).unwrap().to_rgb8()
    }

    fn standard(rgba: &[u8], width: u32, height: u32, quality: u8) -> image::RgbImage {
        let rgb: Vec<u8> = rgba
            .chunks_exact(4)
            .flat_map(|p| [p[0], p[1], p[2]])
            .collect();
        let mut bytes = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut bytes, quality)
            .encode(&rgb, width, height, image::ExtendedColorType::Rgb8)
            .unwrap();
        decode(&bytes)
    }

    fn max_error(source: &[u8], decoded: &image::RgbImage) -> u8 {
        let mut worst = 0u8;
        for (at, chunk) in source.chunks_exact(4).enumerate() {
            let pixel = decoded
                .get_pixel((at as u32) % decoded.width(), (at as u32) / decoded.width())
                .0;
            for channel in 0..3 {
                worst =
                    worst.max((i32::from(pixel[channel]) - i32::from(chunk[channel])).abs() as u8);
            }
        }
        worst
    }

    #[test]
    fn quality_100_jpeg_removes_the_one_code_colour_stage_bias() {
        // #2482: #7C5CD6 over 130x180. The native Figma JPEG decodes to
        // (124, 92, 215); the authored sRGB value is (124, 92, 214).
        let (width, height) = (130u32, 180u32);
        let rgba = solid_rgba([124, 92, 214], width, height);
        let bytes = transcode(&png(width, height, &rgba), "jpeg", 1.0).unwrap();
        let decoded = decode(&bytes);
        assert_eq!(decoded.dimensions(), (width, height));
        for pixel in decoded.pixels() {
            assert_eq!(pixel.0, [124, 92, 215]);
        }
    }

    #[test]
    fn solid_colours_gradients_and_tiles_are_never_worse_than_the_standard_encoder() {
        let (width, height) = (48u32, 24u32);
        let mut rgba = Vec::new();
        for y in 0..height {
            for x in 0..width {
                let [r, g, b] = match x {
                    // Three flat tiles from the #2676 sample, then a gradient
                    // and a high-frequency block.
                    0..=7 => [20, 56, 171],
                    8..=15 => [227, 184, 64],
                    16..=23 => [245, 69, 56],
                    24..=31 => [8 + (x - 24) as u8 * 12, 56, 171],
                    32..=39 => [227, 184 - (y as u8 % 8) * 4, 64],
                    _ => [
                        ((x * 37 + y * 11) % 256) as u8,
                        (y * 61 % 256) as u8,
                        ((x * 13 + y) % 256) as u8,
                    ],
                };
                rgba.extend_from_slice(&[r, g, b, 255]);
            }
        }
        let bytes = transcode(&png(width, height, &rgba), "jpeg", 1.0).unwrap();
        let decoded = decode(&bytes);
        let compensated = max_error(&rgba, &decoded);
        let baseline = max_error(&rgba, &standard(&rgba, width, height, 100));
        assert!(
            compensated <= baseline,
            "compensated {compensated} baseline {baseline}"
        );
        // Flat tiles are exact or one code away; edges keep the encoder's own
        // DCT rounding instead of gaining pre-shift error.
        for y in 0..height {
            for x in 0..24 {
                let source = &rgba[((y * width + x) * 4) as usize..][..3];
                let pixel = decoded.get_pixel(x, y).0;
                for channel in 0..3 {
                    assert!((i32::from(pixel[channel]) - i32::from(source[channel])).abs() <= 1);
                }
            }
        }
    }

    #[test]
    fn the_colour_stage_is_block_scoped_and_quality_100_only() {
        // A non-flat block is left byte-identical to the authored input.
        let mut block = vec![0u8; 8 * 8 * 3];
        for at in 0..8 * 8 {
            block[at * 3] = at as u8;
        }
        let original = block.clone();
        jpeg_roundtrip_flat_blocks(&mut block, 8, 8).unwrap();
        assert_eq!(block, original);
        // A flat block takes the compensated neighbour when one exists.
        let mut flat = vec![124u8, 92, 214].repeat(64);
        jpeg_roundtrip_flat_blocks(&mut flat, 8, 8).unwrap();
        assert_eq!(&flat[..3], &[124, 92, 215]);
        // Quality 90 keeps the previous encoder input: same decoded bytes as
        // the direct image encoder for the same RGB.
        let rgba = solid_rgba([124, 92, 214], 16, 16);
        let ours =
            decode(&transcode_with_quality(&png(16, 16, &rgba), "jpeg", 1.0, Some(90)).unwrap());
        assert_eq!(ours, standard(&rgba, 16, 16, 90));
    }
}

#[cfg(all(test, feature = "extra-raster-formats"))]
mod webp_tag_parity_tests {
    use super::tag_webp_srgb;

    fn legacy_tag_webp_srgb(
        webp: &[u8],
        width: u32,
        height: u32,
        icc: &[u8],
        alpha: bool,
    ) -> Result<Vec<u8>, String> {
        if webp.len() < 12 || &webp[..4] != b"RIFF" || &webp[8..12] != b"WEBP" {
            return Err("Expected WebP".into());
        }
        let side = crate::capacity::export_max_side().min(16_777_216);
    if !(1..=side).contains(&width) || !(1..=side).contains(&height) {
            return Err("WebP canvas is outside the 24-bit size".into());
        }
        let mut chunks = Vec::new();
        let mut at = 12;
        while at + 8 <= webp.len() {
            let tag: [u8; 4] = webp[at..at + 4].try_into().unwrap();
            let size = u32::from_le_bytes(webp[at + 4..at + 8].try_into().unwrap()) as usize;
            let end = at + 8 + size;
            if end > webp.len() {
                return Err("Truncated WebP chunk".into());
            }
            chunks.push((tag, webp[at + 8..end].to_vec()));
            at = end + (size % 2);
        }
        if chunks.iter().any(|(tag, _)| tag == b"ICCP") {
            return Ok(webp.to_vec());
        }
        let mut flags = if alpha { 0x30 } else { 0x20 };
        let mut body = Vec::new();
        if let Some(index) = chunks.iter().position(|(tag, _)| tag == b"VP8X") {
            let existing = &chunks[index].1;
            if existing.is_empty() {
                return Err("VP8X chunk is empty".into());
            }
            flags |= existing[0];
            let mut payload = existing.clone();
            payload[0] = flags;
            body.extend(super::riff_chunk(b"VP8X", &payload));
            body.extend(super::riff_chunk(b"ICCP", icc));
            for (i, (tag, data)) in chunks.iter().enumerate() {
                if i != index {
                    body.extend(super::riff_chunk(tag, data));
                }
            }
        } else {
            let mut canvas = [0_u8; 10];
            canvas[0] = flags;
            let width_m1 = width - 1;
            let height_m1 = height - 1;
            canvas[4] = width_m1 as u8;
            canvas[5] = (width_m1 >> 8) as u8;
            canvas[6] = (width_m1 >> 16) as u8;
            canvas[7] = height_m1 as u8;
            canvas[8] = (height_m1 >> 8) as u8;
            canvas[9] = (height_m1 >> 16) as u8;
            body.extend(super::riff_chunk(b"VP8X", &canvas));
            body.extend(super::riff_chunk(b"ICCP", icc));
            for (tag, data) in &chunks {
                body.extend(super::riff_chunk(tag, data));
            }
        }
        let mut out = b"RIFF".to_vec();
        out.extend_from_slice(&(body.len() as u32 + 4).to_le_bytes());
        out.extend_from_slice(b"WEBP");
        out.extend(body);
        Ok(out)
    }

    fn riff_file(chunks: &[(&[u8; 4], &[u8])]) -> Vec<u8> {
        let mut body = Vec::new();
        for (tag, data) in chunks {
            body.extend_from_slice(&super::riff_chunk(tag, data));
        }
        let mut out = b"RIFF".to_vec();
        out.extend_from_slice(&(body.len() as u32 + 4).to_le_bytes());
        out.extend_from_slice(b"WEBP");
        out.extend(body);
        out
    }

    #[test]
    fn streaming_tag_matches_legacy_bytes_for_every_chunk_layout() {
        let icc: Vec<u8> = (0..=40).map(|v| v as u8).collect();
        let vp8 = [1u8, 2, 3];
        let vp8l = [4u8, 5, 6, 7];
        let vp8x_odd = [0x10u8, 1, 2, 3, 4, 5, 6, 7, 8, 9];
        let vp8x_even = [0x04u8; 10];
        let iccp = [9u8, 8, 7];
        let cases = [
            (riff_file(&[(b"VP8 ", &vp8)]), false),
            (riff_file(&[(b"VP8L", &vp8l)]), true),
            (
                riff_file(&[(b"VP8X", &vp8x_odd), (b"VP8L", &vp8l), (b"ANIM", &vp8)]),
                false,
            ),
            (riff_file(&[(b"VP8X", &vp8x_even), (b"VP8 ", &vp8)]), true),
            (
                riff_file(&[(b"VP8X", &vp8x_even), (b"ICCP", &iccp), (b"VP8 ", &vp8)]),
                false,
            ),
        ];
        for (webp, alpha) in cases {
            let expected = legacy_tag_webp_srgb(&webp, 321, 123, &icc, alpha);
            let actual = tag_webp_srgb(&webp, 321, 123, &icc, alpha);
            assert_eq!(actual, expected, "alpha={alpha} len={}", webp.len());
        }
        let empty_vp8x = riff_file(&[(b"VP8X", &[])]);
        assert_eq!(
            tag_webp_srgb(&empty_vp8x, 1, 1, &icc, false),
            legacy_tag_webp_srgb(&empty_vp8x, 1, 1, &icc, false),
        );
        let mut truncated = riff_file(&[(b"VP8 ", &vp8l)]);
        truncated.truncate(truncated.len() - 2);
        assert!(tag_webp_srgb(&truncated, 1, 1, &icc, false).is_err());
        assert_eq!(
            tag_webp_srgb(&truncated, 1, 1, &icc, false),
            legacy_tag_webp_srgb(&truncated, 1, 1, &icc, false),
        );
    }
}
