//! Trim the kernel's encoded raster, so even a one-code-value alpha
//! survives. Images within a bounded 32 MiB pixel budget decode once while
//! scanning alpha bounds word-wise; larger rasters stream in two passes.
use std::io::{Cursor, Write};

const SINGLE_PASS_TRIM_BYTES: usize = 32 * 1024 * 1024;
const ALPHA_MASK_RGBA8_U64: u64 = u64::from_ne_bytes([0, 0, 0, 0xFF, 0, 0, 0, 0xFF]);

fn decode(bytes: &[u8]) -> Result<png::Reader<Cursor<&[u8]>>, String> {
    png::Decoder::new(Cursor::new(bytes))
        .read_info()
        .map_err(|e| e.to_string())
}

#[inline]
fn row_has_nonzero_alpha_8(row: &[u8]) -> bool {
    let (chunks, tail) = row.as_chunks::<8>();
    for chunk in chunks {
        if (u64::from_ne_bytes(*chunk) & ALPHA_MASK_RGBA8_U64) != 0 {
            return true;
        }
    }
    tail.chunks_exact(4).any(|px| px[3] != 0)
}

#[inline]
fn row_has_nonzero_alpha_16(row: &[u8]) -> bool {
    row.chunks_exact(8).any(|px| (px[6] | px[7]) != 0)
}

/// Update horizontal/vertical non-transparent bounds for one scanline, skipping
/// already-covered interior columns and scanning 8-bit rows 2 pixels per word.
#[inline]
fn scan_row_alpha(
    row: &[u8],
    sample: usize,
    width: usize,
    y: usize,
    x0: &mut usize,
    y0: &mut usize,
    x1: &mut usize,
    y1: &mut usize,
) {
    if sample == 1 {
        if *x0 == 0 && *x1 == width {
            if row_has_nonzero_alpha_8(row) {
                if *y0 > y {
                    *y0 = y;
                }
                *y1 = y + 1;
            }
            return;
        }
        // Find first non-zero alpha pixel up to current x0 (or full row if none found yet).
        let left_limit = if *x1 == 0 { width } else { *x0 };
        let mut first_opaque = None;
        let mut x = 0;
        while x + 2 <= left_limit {
            let word = u64::from_ne_bytes([
                row[x * 4],
                row[x * 4 + 1],
                row[x * 4 + 2],
                row[x * 4 + 3],
                row[x * 4 + 4],
                row[x * 4 + 5],
                row[x * 4 + 6],
                row[x * 4 + 7],
            ]);
            if (word & ALPHA_MASK_RGBA8_U64) != 0 {
                first_opaque = Some(if row[x * 4 + 3] != 0 { x } else { x + 1 });
                break;
            }
            x += 2;
        }
        if first_opaque.is_none() && x < left_limit && row[x * 4 + 3] != 0 {
            first_opaque = Some(x);
        }
        if let Some(left) = first_opaque {
            if left < *x0 {
                *x0 = left;
            }
            if *y0 > y {
                *y0 = y;
            }
            *y1 = y + 1;
            // Scan inward from the right only down to max(*x1, left + 1).
            let stop = (*x1).max(left + 1);
            let mut rx = width;
            while rx >= stop + 2 {
                let base = (rx - 2) * 4;
                let word = u64::from_ne_bytes([
                    row[base],
                    row[base + 1],
                    row[base + 2],
                    row[base + 3],
                    row[base + 4],
                    row[base + 5],
                    row[base + 6],
                    row[base + 7],
                ]);
                if (word & ALPHA_MASK_RGBA8_U64) != 0 {
                    *x1 = if row[base + 7] != 0 { rx } else { rx - 1 };
                    return;
                }
                rx -= 2;
            }
            while rx > stop {
                if row[(rx - 1) * 4 + 3] != 0 {
                    *x1 = rx;
                    return;
                }
                rx -= 1;
            }
            if *x1 < left + 1 {
                *x1 = left + 1;
            }
            return;
        }
        if *x1 == 0 {
            return;
        }
        // Left side up to *x0 was empty; check right side down to *x1, or interior for y1.
        let mut rx = width;
        while rx >= *x1 + 2 {
            let base = (rx - 2) * 4;
            let word = u64::from_ne_bytes([
                row[base],
                row[base + 1],
                row[base + 2],
                row[base + 3],
                row[base + 4],
                row[base + 5],
                row[base + 6],
                row[base + 7],
            ]);
            if (word & ALPHA_MASK_RGBA8_U64) != 0 {
                *x1 = if row[base + 7] != 0 { rx } else { rx - 1 };
                if *y0 > y {
                    *y0 = y;
                }
                *y1 = y + 1;
                return;
            }
            rx -= 2;
        }
        while rx > *x1 {
            if row[(rx - 1) * 4 + 3] != 0 {
                *x1 = rx;
                if *y0 > y {
                    *y0 = y;
                }
                *y1 = y + 1;
                return;
            }
            rx -= 1;
        }
        if row_has_nonzero_alpha_8(&row[*x0 * 4..*x1 * 4]) {
            if *y0 > y {
                *y0 = y;
            }
            *y1 = y + 1;
        }
        return;
    }

    if *x0 == 0 && *x1 == width {
        if row_has_nonzero_alpha_16(row) {
            if *y0 > y {
                *y0 = y;
            }
            *y1 = y + 1;
        }
        return;
    }
    let stride = 8;
    for (x, pixel) in row.chunks_exact(stride).enumerate() {
        if (pixel[6] | pixel[7]) != 0 {
            *x0 = (*x0).min(x);
            *x1 = (*x1).max(x + 1);
            *y0 = (*y0).min(y);
            *y1 = y + 1;
        }
    }
}

fn edges(bytes: &[u8]) -> Result<[usize; 4], String> {
    let mut reader = decode(bytes)?;
    let info = reader.info();
    let (width, height) = (info.width as usize, info.height as usize);
    let sample = match info.bit_depth {
        png::BitDepth::Eight => 1,
        png::BitDepth::Sixteen => 2,
        _ => return Err("Expected 8- or 16-bit RGBA export".into()),
    };
    if info.color_type != png::ColorType::Rgba || info.interlaced {
        return Err("Expected non-interlaced RGBA export".into());
    }
    let mut x0 = width;
    let mut x1 = 0;
    let mut y0 = height;
    let mut y1 = 0;
    for y in 0..height {
        let row = reader
            .next_row()
            .map_err(|e| e.to_string())?
            .ok_or("Incomplete export row")?;
        scan_row_alpha(
            row.data(),
            sample,
            width,
            y,
            &mut x0,
            &mut y0,
            &mut x1,
            &mut y1,
        );
    }
    Ok([x0, y0, x1, y1])
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Axis {
    Width,
    Height,
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Fit {
    axis: Axis,
    remaining_pixels: u64,
}

/// A fixed-width or fixed-height preset measures the visible bounds before
/// scaling. Re-render there to keep the raster sharp and the requested side
/// exact. Admission applies to the probe and the final render independently.
pub(super) fn fit(
    engine: &mut crate::Engine,
    mut request: super::RegionRequest,
    fit: Fit,
    bit_depth: Option<u8>,
) -> Result<Vec<u8>, String> {
    let requested = super::region_plan(request.bounds, request.scale)?;
    request.scale = 1.;
    // A default-depth probe can quantize faint 16-bit alpha down to zero
    // before bounds are measured. Keep the legacy probe for other depths.
    let probe = if bit_depth == Some(16) {
        engine.render_region_png_with_depth(&request, bit_depth)?
    } else {
        engine.render_region_png(&request)?
    };
    let [x0, y0, x1, y1] = edges(&probe)?;
    if x1 == 0 && fit.remaining_pixels >= 1 {
        return transparent_edges(probe);
    }
    drop(probe);
    if fit.remaining_pixels == 0 {
        return Err("Export batch exceeds its pixel budget".into());
    }
    request.bounds.x += x0 as f64;
    request.bounds.y += y0 as f64;
    request.bounds.width = (x1 - x0) as f64;
    request.bounds.height = (y1 - y0) as f64;
    request.scale = match fit.axis {
        Axis::Width => requested.width as f64 / request.bounds.width,
        Axis::Height => requested.height as f64 / request.bounds.height,
    };
    let planned = super::region_plan(request.bounds, request.scale)?;
    if u64::from(planned.width) * u64::from(planned.height) > fit.remaining_pixels {
        return Err("Export batch exceeds its pixel budget".into());
    }
    let rendered = engine.render_region_png_with_depth(&request, bit_depth)?;
    // A 1x probe rounds subpixel bounds outward to whole pixels; when scaling
    // up, re-check the rendered edges and refine/trim residual transparent margins (#4942).
    if request.scale > 1. + 1e-6 {
        let [ex0, ey0, ex1, ey1] = edges(&rendered)?;
        if ex1 == 0 {
            return transparent_edges(rendered);
        }
        if ex0 > 0 || ey0 > 0 || ex1 < planned.width as usize || ey1 < planned.height as usize {
            let inv = 1. / request.scale;
            let refined_w = (ex1 - ex0) as f64 * inv;
            let refined_h = (ey1 - ey0) as f64 * inv;
            if refined_w > 1e-6 && refined_h > 1e-6 {
                request.bounds.x += ex0 as f64 * inv;
                request.bounds.y += ey0 as f64 * inv;
                request.bounds.width = refined_w;
                request.bounds.height = refined_h;
                request.scale = match fit.axis {
                    Axis::Width => requested.width as f64 / request.bounds.width,
                    Axis::Height => requested.height as f64 / request.bounds.height,
                };
                if let Ok(refined_plan) = super::region_plan(request.bounds, request.scale)
                    && u64::from(refined_plan.width) * u64::from(refined_plan.height)
                        <= fit.remaining_pixels
                {
                    let refined = engine.render_region_png_with_depth(&request, bit_depth)?;
                    return transparent_edges(refined);
                }
            }
            return transparent_edges(rendered);
        }
    }
    Ok(rendered)
}

pub(super) fn transparent_edges(bytes: Vec<u8>) -> Result<Vec<u8>, String> {
    let mut reader = decode(&bytes)?;
    let mut info = reader.info().clone();
    let (width, height) = (info.width as usize, info.height as usize);
    let sample = match info.bit_depth {
        png::BitDepth::Eight => 1,
        png::BitDepth::Sixteen => 2,
        _ => return Err("Expected 8- or 16-bit RGBA export".into()),
    };
    if info.color_type != png::ColorType::Rgba || info.interlaced {
        return Err("Expected non-interlaced RGBA export".into());
    }
    let stride = 4 * sample;
    let row_bytes = width
        .checked_mul(stride)
        .ok_or("Export row size overflow")?;
    let total_bytes = row_bytes.checked_mul(height);

    // Decode once into memory when within the bounded 32 MiB budget, eliminating
    // a second full PNG zlib inflate pass while keeping huge rasters streaming.
    let (mut x0, mut y0, mut x1, mut y1, cached_rows) =
        if let Some(total) = total_bytes.filter(|&n| n <= SINGLE_PASS_TRIM_BYTES) {
            let mut buffer = Vec::with_capacity(total);
            let mut x0 = width;
            let mut x1 = 0;
            let mut y0 = height;
            let mut y1 = 0;
            for y in 0..height {
                let row = reader
                    .next_row()
                    .map_err(|e| e.to_string())?
                    .ok_or("Incomplete export row")?;
                let data = row.data();
                scan_row_alpha(data, sample, width, y, &mut x0, &mut y0, &mut x1, &mut y1);
                buffer.extend_from_slice(data);
            }
            drop(reader);
            (x0, y0, x1, y1, Some(buffer))
        } else {
            drop(reader);
            let [x0, y0, x1, y1] = edges(&bytes)?;
            (x0, y0, x1, y1, None)
        };

    // Sketch exports a fully transparent bitmap as one pixel.
    if x1 == 0 {
        (x0, x1, y0, y1) = (0, 1, 0, 1);
    }
    if x1 - x0 == width && y1 - y0 == height {
        return Ok(bytes);
    }
    info.width = (x1 - x0) as u32;
    info.height = (y1 - y0) as u32;
    // As in begin_tagged_png, writing sRGB separately retains an accompanying
    // ICC profile. png::Encoder does not emit cICP from Info.
    let srgb = info.srgb.take();
    let cicp = info.coding_independent_code_points.take();
    let mut output = Vec::new();
    let mut encoder = png::Encoder::with_info(&mut output, info).map_err(|e| e.to_string())?;
    encoder.set_compression(png::Compression::Fast);
    let mut writer = encoder.write_header().map_err(|e| e.to_string())?;
    if let Some(intent) = srgb {
        writer
            .write_chunk(png::chunk::ChunkType(*b"sRGB"), &[intent as u8])
            .map_err(|e| e.to_string())?;
    }
    if let Some(tag) = cicp {
        writer
            .write_chunk(
                png::chunk::ChunkType(*b"cICP"),
                &[
                    tag.color_primaries,
                    tag.transfer_function,
                    tag.matrix_coefficients,
                    u8::from(tag.is_video_full_range_image),
                ],
            )
            .map_err(|e| e.to_string())?;
    }
    let mut rows = writer.stream_writer().map_err(|e| e.to_string())?;
    if let Some(buffer) = cached_rows {
        for y in y0..y1 {
            let row_start = y * row_bytes;
            rows.write_all(&buffer[row_start + x0 * stride..row_start + x1 * stride])
                .map_err(|e| e.to_string())?;
        }
    } else {
        let mut reader = decode(&bytes)?;
        for y in 0..y1 {
            let row = reader
                .next_row()
                .map_err(|e| e.to_string())?
                .ok_or("Incomplete export row")?;
            if y >= y0 {
                rows.write_all(&row.data()[x0 * stride..x1 * stride])
                    .map_err(|e| e.to_string())?;
            }
        }
    }
    rows.finish().map_err(|e| e.to_string())?;
    writer.finish().map_err(|e| e.to_string())?;
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{color::ColorSpace, export::encode_tagged_rgba};

    #[test]
    fn transparent_trim_keeps_partial_alpha_and_color_tags() {
        for space in [ColorSpace::Srgb, ColorSpace::DisplayP3] {
            let mut rgba = [0; 4 * 3 * 2];
            rgba[16..20].copy_from_slice(&[12, 24, 36, 1]);
            let input = encode_tagged_rgba(3, 2, &rgba, space).unwrap();
            let mut reference = png::Decoder::new(Cursor::new(&input)).read_info().unwrap();
            reference.next_frame(&mut rgba).unwrap();
            let output = transparent_edges(input.clone()).unwrap();
            let mut reader = png::Decoder::new(Cursor::new(&output)).read_info().unwrap();
            let mut one = [0; 4];
            let frame = reader.next_frame(&mut one).unwrap();
            assert_eq!((frame.width, frame.height), (1, 1));
            assert_eq!(&one, &rgba[16..20]);
            assert_eq!(reader.info().icc_profile, reference.info().icc_profile);
            assert_eq!(reader.info().srgb, reference.info().srgb);
            assert_eq!(
                reader.info().coding_independent_code_points,
                reference.info().coding_independent_code_points
            );
        }
    }

    #[test]
    fn fit_trim_probes_at_requested_sixteen_bit_alpha_precision_3925() {
        let mut engine = crate::Engine::new();
        engine.load_document(&serde_json::json!({
            "schemaVersion":19, "id":"d", "name":"d",
            "pages":[{"id":"p","name":"Page","background":"#000000","children":["f","o"]}],
            "nodes":{
                "f":{"id":"f","kind":"rectangle","width":8,"height":8,"opacity":0.0005,
                     "transform":[1,0,0,1,4,4],"fills":[{"kind":"solid","color":"#ee3300"}]},
                "o":{"id":"o","kind":"rectangle","width":8,"height":8,
                     "transform":[1,0,0,1,44,36],"fills":[{"kind":"solid","color":"#ee3300"}]}
            }
        }).to_string()).unwrap();
        for (axis, side, w, h) in [("width", 48., 128, 107), ("height", 40., 154, 128)] {
            let mut request = serde_json::json!({
                "pageId":"p","bounds":{"x":0,"y":0,"width":64,"height":64},"scale":2,
                "bitDepth":16,"rasterProfile":"analytic","trimTransparentPixels":true,
                "fitTrimmed":{"axis":axis,"remainingPixels":1000000}
            });
            let fitted = engine.render_region_png_json(&request.to_string()).unwrap();
            let image = decode(&fitted).unwrap();
            assert_eq!(
                (
                    image.info().width,
                    image.info().height,
                    image.info().bit_depth
                ),
                (w, h, png::BitDepth::Sixteen)
            );
            request["bitDepth"] = 8.into();
            let legacy = engine.render_region_png_json(&request.to_string()).unwrap();
            let image = decode(&legacy).unwrap();
            assert_eq!(
                (
                    image.info().width,
                    image.info().height,
                    image.info().bit_depth
                ),
                (128, 128, png::BitDepth::Eight)
            );
            request["bitDepth"] = 16.into();
            request["fitTrimmed"]["remainingPixels"] = (w * h - 1).into();
            assert!(
                engine
                    .render_region_png_json(&request.to_string())
                    .unwrap_err()
                    .contains("pixel budget")
            );
            let object = request.as_object_mut().unwrap();
            object.remove("fitTrimmed");
            object.remove("trimTransparentPixels");
            request["bounds"] = serde_json::json!({"x":4,"y":4,"width":48,"height":40});
            request["scale"] = (128. / side).into();
            let expected = engine.render_region_png_json(&request.to_string()).unwrap();
            assert_eq!(fitted, expected);
        }
    }

    #[test]
    fn transparent_trim_keeps_all_sixteen_bits_and_rejects_unknown_region_fields() {
        let mut bytes = Vec::new();
        let samples = [0, 0, 0, 0, 0, 0, 0, 0, 32, 11, 42, 21, 52, 31, 0, 1];
        let mut encoder = png::Encoder::new(&mut bytes, 2, 1);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Sixteen);
        encoder
            .write_header()
            .unwrap()
            .write_image_data(&samples)
            .unwrap();
        let output = transparent_edges(bytes).unwrap();
        let mut reader = png::Decoder::new(Cursor::new(&output)).read_info().unwrap();
        let mut one = [0; 8];
        assert_eq!(
            reader.next_frame(&mut one).unwrap().bit_depth,
            png::BitDepth::Sixteen
        );
        assert_eq!(one, samples[8..]);
        let request = serde_json::json!({"pageId":"p", "bounds":{"x":0,"y":0,"width":1,"height":1},
            "scale":1, "trimTransparentPixels": true, "unknown":1});
        assert!(serde_json::from_value::<super::super::ImageRegion>(request).is_err());
    }
}
