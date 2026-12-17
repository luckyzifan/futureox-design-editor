//! Trim the kernel's encoded raster, so even a one-code-value alpha
//! survives. Two streaming passes avoid a full-size decoded image copy.
use std::io::{Cursor, Write};

fn decode(bytes: &[u8]) -> Result<png::Reader<Cursor<&[u8]>>, String> {
    png::Decoder::new(Cursor::new(bytes))
        .read_info()
        .map_err(|e| e.to_string())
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
    let stride = 4 * sample;
    for y in 0..height {
        let row = reader
            .next_row()
            .map_err(|e| e.to_string())?
            .ok_or("Incomplete export row")?;
        for (x, pixel) in row.data().chunks_exact(stride).enumerate() {
            if pixel[3 * sample..].iter().any(|byte| *byte != 0) {
                x0 = x0.min(x);
                x1 = x1.max(x + 1);
                y0 = y0.min(y);
                y1 = y + 1;
            }
        }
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
    engine.render_region_png_with_depth(&request, bit_depth)
}

pub(super) fn transparent_edges(bytes: Vec<u8>) -> Result<Vec<u8>, String> {
    let [mut x0, mut y0, mut x1, mut y1] = edges(&bytes)?;
    let mut reader = decode(&bytes)?;
    let mut info = reader.info().clone();
    let (width, height) = (info.width as usize, info.height as usize);
    let stride = 4 * (info.bit_depth as usize / 8);
    // Sketch exports a fully transparent bitmap as one pixel.
    if x1 == 0 {
        (x0, x1, y0, y1) = (0, 1, 0, 1);
    }
    if x1 - x0 == width && y1 - y0 == height {
        drop(reader);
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
