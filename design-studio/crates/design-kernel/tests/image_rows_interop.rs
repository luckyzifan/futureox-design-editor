use base64::Engine as _;
use futureox_design_color::image_color;
use futureox_design_kernel::{
    color::{ColorSettings, ColorSpace},
    image_rows::{Decoder, ROW_PIXELS},
    paint::Images,
};

fn uri(width: u32, height: u32, color: png::ColorType) -> String {
    let mut bytes = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut bytes, width, height);
        encoder.set_color(color);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().unwrap();
        let data: Vec<_> = (0..width as usize * height as usize * color.samples())
            .map(|i| ((i * 19 + 3) % 256) as u8)
            .collect();
        writer.write_image_data(&data).unwrap();
    }
    format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    )
}

#[test]
fn streamed_rows_match_full_native_color_and_premultiplication_bits() {
    for color in [
        png::ColorType::Grayscale,
        png::ColorType::GrayscaleAlpha,
        png::ColorType::Rgb,
        png::ColorType::Rgba,
    ] {
        let data = uri(1025, 513, color);
        for space in [ColorSpace::Srgb, ColorSpace::DisplayP3] {
            let settings = ColorSettings {
                document_space: space,
                ..Default::default()
            };
            let mut images = Images::default();
            images.set_color_settings(Some(settings));
            let expected = images.image(&data).unwrap();
            let mut rows = Decoder::new(&data, Some(settings)).unwrap();
            let mut actual = Vec::new();
            loop {
                let part = rows.next_rows().unwrap();
                if part.is_empty() {
                    break;
                }
                assert!(part.len() <= ROW_PIXELS * 4);
                actual.extend(part);
            }
            let expected: Vec<_> = expected
                .pixels
                .iter()
                .flat_map(|p| p.0)
                .map(f32::to_bits)
                .collect();
            assert_eq!(
                actual.into_iter().map(f32::to_bits).collect::<Vec<_>>(),
                expected
            );
        }
    }
}

#[test]
fn large_image_stream_keeps_full_dimensions_without_lifting_full_decode_guard() {
    let data = uri(4096, 2304, png::ColorType::Rgba);
    let settings = ColorSettings {
        document_space: ColorSpace::Srgb,
        ..Default::default()
    };
    let mut images = Images::default();
    images.set_color_settings(Some(settings));
    assert!(
        images
            .image(&data)
            .err()
            .unwrap()
            .contains("Decoded image budget exceeded")
    );
    let mut decoder = Decoder::new(&data, Some(settings)).unwrap();
    let mut pixels = 0;
    loop {
        let part = decoder.next_rows().unwrap();
        if part.is_empty() {
            break;
        }
        assert!(part.len() <= ROW_PIXELS * 4);
        pixels += part.len() / 4;
    }
    assert_eq!(pixels, 4096 * 2304);
}

#[test]
fn multiple_icc_strips_prepare_once_and_match_the_complete_decoder() {
    let profile = moxcms::ColorProfile::new_display_p3().encode().unwrap();
    let mut info = png::Info::with_size(1024, 513);
    info.color_type = png::ColorType::Rgba;
    info.bit_depth = png::BitDepth::Eight;
    info.icc_profile = Some(std::borrow::Cow::Owned(profile));
    let mut encoded = Vec::new();
    png::Encoder::with_info(&mut encoded, info)
        .unwrap()
        .write_header()
        .unwrap()
        .write_image_data(&[127, 63, 31, 191].repeat(1024 * 513))
        .unwrap();
    let uri = format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(encoded)
    );
    for settings in [None, Some(ColorSettings::default())] {
        let mut images = Images::default();
        images.set_color_settings(settings);
        let reference = images.image(&uri).unwrap();
        let before = image_color::icc_preparations();
        let mut decoder = Decoder::new(&uri, settings).unwrap();
        let mut offset = 0;
        let mut strips = 0;
        loop {
            let strip = decoder.next_rows().unwrap();
            if strip.is_empty() {
                break;
            }
            strips += 1;
            for (actual, expected) in strip.chunks_exact(4).zip(&reference.pixels[offset..]) {
                let actual: [f32; 4] = actual.try_into().unwrap();
                assert_eq!(actual.map(f32::to_bits), expected.0.map(f32::to_bits));
            }
            offset += strip.len() / 4;
        }
        assert_eq!(offset, 1024 * 513);
        assert!(strips > 1);
        assert_eq!(image_color::icc_preparations() - before, 1);
    }
}

#[test]
fn sixteen_bit_rows_keep_original_channel_and_alpha_precision() {
    for color in [
        png::ColorType::Grayscale,
        png::ColorType::GrayscaleAlpha,
        png::ColorType::Rgb,
        png::ColorType::Rgba,
    ] {
        let mut encoded = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut encoded, 1025, 257);
            encoder.set_color(color);
            encoder.set_depth(png::BitDepth::Sixteen);
            let data: Vec<_> = (0..1025 * 257 * color.samples())
                .flat_map(|i| ((i * 19 + 3) as u16).to_be_bytes())
                .collect();
            encoder
                .write_header()
                .unwrap()
                .write_image_data(&data)
                .unwrap();
        }
        let data = format!(
            "data:image/png;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(encoded)
        );
        let settings = ColorSettings {
            document_space: ColorSpace::DisplayP3,
            ..Default::default()
        };
        let mut images = Images::default();
        images.set_color_settings(Some(settings));
        let reference = images.image(&data).unwrap();
        let mut decoder = Decoder::new(&data, Some(settings)).unwrap();
        let mut offset = 0;
        loop {
            let strip = decoder.next_rows().unwrap();
            if strip.is_empty() {
                break;
            }
            for (actual, expected) in strip.chunks_exact(4).zip(&reference.pixels[offset..]) {
                assert_eq!(
                    actual.iter().map(|n| n.to_bits()).collect::<Vec<_>>(),
                    expected.0.map(f32::to_bits)
                );
            }
            offset += strip.len() / 4;
        }
        assert_eq!(offset, reference.pixels.len());
    }
}

#[test]
fn row_stream_has_no_whole_image_pixel_or_8192_dimension_quota() {
    let settings = ColorSettings {
        document_space: ColorSpace::Srgb,
        ..Default::default()
    };
    let mut images = Images::default();
    images.set_color_settings(Some(settings));
    let reference = images
        .image(&uri(256, 1, png::ColorType::Grayscale))
        .unwrap();
    for (width, height) in [(17, 8193), (4097, 4096)] {
        let data = uri(width, height, png::ColorType::Grayscale);
        let mut decoder = Decoder::new(&data, Some(settings)).unwrap();
        assert_eq!((decoder.width(), decoder.height()), (width, height));
        let mut count = 0;
        loop {
            let strip = decoder.next_rows().unwrap();
            if strip.is_empty() {
                break;
            }
            assert!(strip.len() <= ROW_PIXELS * 4);
            // The source generator is deterministic, so verify every
            // decoded pixel across strip boundaries without a full image.
            for pixel in strip.chunks_exact(4) {
                for (actual, expected) in pixel.iter().zip(reference.pixels[count % 256].0) {
                    assert_eq!(actual.to_bits(), expected.to_bits());
                }
                count += 1;
            }
        }
        assert_eq!(count, width as usize * height as usize);
    }
}

#[test]
fn null_color_settings_json_opens_unmanaged_rows_and_does_not_linearize() {
    let data = uri(8, 4, png::ColorType::Rgba);
    let rejected = serde_json::from_str::<ColorSettings>("null")
        .unwrap_err()
        .to_string();
    assert!(
        rejected.contains("invalid type: null, expected struct ColorSettings"),
        "{rejected}"
    );
    let mut unmanaged = Decoder::from_settings_json(&data, "null").unwrap();
    let mut actual = Vec::new();
    loop {
        let part = unmanaged.next_rows().unwrap();
        if part.is_empty() {
            break;
        }
        actual.extend(part);
    }
    let mut images = Images::default();
    images.set_color_settings(None);
    let expected = images.image(&data).unwrap();
    assert_eq!(
        actual.iter().map(|v| v.to_bits()).collect::<Vec<_>>(),
        expected
            .pixels
            .iter()
            .flat_map(|p| p.0)
            .map(f32::to_bits)
            .collect::<Vec<_>>()
    );
    let mut managed = Decoder::new(&data, Some(ColorSettings::default())).unwrap();
    let mut linear = Vec::new();
    loop {
        let part = managed.next_rows().unwrap();
        if part.is_empty() {
            break;
        }
        linear.extend(part);
    }
    assert_ne!(
        actual.iter().map(|v| v.to_bits()).collect::<Vec<_>>(),
        linear.iter().map(|v| v.to_bits()).collect::<Vec<_>>()
    );
    let straight = Decoder::from_settings_json(&data, "null")
        .unwrap()
        .straight_srgb8()
        .unwrap();
    assert_eq!(straight.len(), 8 * 4 * 4);
    assert!(
        Decoder::from_settings_json(&data, "null")
            .unwrap()
            .window(1, 1, 2, 2)
            .is_ok()
    );
}
