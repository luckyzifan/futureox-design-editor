use super::*;
#[test]
fn ordinary_jpeg_bytes_reconstruct_the_native_float_decode() {
    let mut input = Vec::new();
    let pixels = (0..769 * 3)
        .map(|i| ((i * 43 + i / 7) % 256) as u8)
        .collect::<Vec<_>>();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut input, 92)
        .encode(&pixels, 769, 1, image::ExtendedColorType::Rgb8)
        .unwrap();
    let uri = format!(
        "data:image/jpeg;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&input)
    );
    let packed = source_jpeg_srgb8(&uri).unwrap();
    assert_eq!(u32::from_le_bytes(packed[..4].try_into().unwrap()), 769);
    let mut reference = image::load_from_memory_with_format(&input, image::ImageFormat::Jpeg)
        .unwrap()
        .into_rgba32f();
    image_color::to_working(&mut reference, ColorSettings::default(), None, None).unwrap();
    let [rgb, alpha] = srgb8_channels();
    for (raw, pixel) in packed[8..].chunks_exact(4).zip(reference.pixels()) {
        let from_row = Pixel::rgba(
            rgb[raw[0] as usize],
            rgb[raw[1] as usize],
            rgb[raw[2] as usize],
            alpha[raw[3] as usize],
        );
        assert_eq!(
            from_row.0.map(f32::to_bits),
            Pixel::rgba(pixel[0], pixel[1], pixel[2], pixel[3])
                .0
                .map(f32::to_bits)
        );
    }
    assert!(source_jpeg_srgb8("data:image/jpeg;base64,invalid").is_err());
    assert!(
        source_jpeg_srgb8("data:image/png;base64,AAAA")
            .unwrap()
            .is_empty()
    );
}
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
            let mut images = crate::paint::Images::default();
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
fn source_windows_and_straight_srgb_table_reconstruct_the_full_float_upload() {
    let input = uri(17, 11, png::ColorType::Rgba);
    let settings = ColorSettings::default();
    let mut full = Decoder::new(&input, Some(settings)).unwrap();
    let reference = full.next_rows().unwrap();
    let mut crop = Decoder::new(&input, Some(settings)).unwrap();
    let pixels = crop.window(3, 4, 6, 2).unwrap();
    for y in 0..2 {
        assert_eq!(
            &pixels[y * 24..(y + 1) * 24],
            &reference[((y + 4) * 17 + 3) * 4..((y + 4) * 17 + 9) * 4]
        );
    }
    let raw = Decoder::new(&input, Some(settings))
        .unwrap()
        .straight_srgb8()
        .unwrap();
    let table = straight_srgb8_table().unwrap();
    let value =
        |index: usize| f32::from_le_bytes(table[index * 4..index * 4 + 4].try_into().unwrap());
    for (i, p) in raw.chunks_exact(4).enumerate() {
        let a = value(256 + usize::from(p[3]));
        assert_eq!(a.to_bits(), reference[i * 4 + 3].to_bits());
        for c in 0..3 {
            assert_eq!(
                (value(usize::from(p[c])) * a).to_bits(),
                reference[i * 4 + c].to_bits()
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
    let mut images = crate::paint::Images::default();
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
fn encoded_payload_over_twelve_mib_is_a_stream_not_an_admission_failure() {
    let mut encoded = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut encoded, 3072, 1024);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.set_compression(png::Compression::NoCompression);
        encoder
            .write_header()
            .unwrap()
            .write_image_data(&[127, 63, 31, 255].repeat(3072 * 1024))
            .unwrap();
    }
    let data = format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(encoded)
    );
    assert!(data.len() > 12 * 1024 * 1024);
    let settings = ColorSettings {
        document_space: ColorSpace::Srgb,
        ..Default::default()
    };
    let mut decoder = Decoder::new(&data, Some(settings)).unwrap();
    let mut count = 0;
    loop {
        let strip = decoder.next_rows().unwrap();
        if strip.is_empty() {
            break;
        }
        assert!(strip.len() <= ROW_PIXELS * 4);
        assert!(
            strip
                .chunks_exact(4)
                .all(|p| p[0] > p[1] && p[1] > p[2] && p[2] > 0. && p[3] == 1.)
        );
        count += strip.len() / 4;
    }
    assert_eq!(count, 3072 * 1024);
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
        let mut images = crate::paint::Images::default();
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
        let mut images = crate::paint::Images::default();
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
    let mut images = crate::paint::Images::default();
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
fn truncated_source_never_returns_a_successful_final_strip() {
    let original = uri(3, 3, png::ColorType::Rgba);
    let mut bytes = base64::engine::general_purpose::STANDARD
        .decode(original.split_once(',').unwrap().1)
        .unwrap();
    bytes.truncate(bytes.len() - 9);
    let data = format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    );
    let settings = ColorSettings {
        document_space: ColorSpace::Srgb,
        ..Default::default()
    };
    let mut decoder = Decoder::new(&data, Some(settings)).unwrap();
    assert!(decoder.next_rows().is_err());
    assert!(decoder.next_rows().is_err());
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
    let mut images = crate::paint::Images::default();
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
fn fnv1a(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for &byte in bytes {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}
fn crc32(data: &[u8]) -> u32 {
    let mut crc = !0u32;
    for &byte in data {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xedb8_8320 & mask);
        }
    }
    !crc
}
/// Rebuild one PNG chunk around `mutate(d)` with a freshly computed CRC, so
/// payload mutations stay structurally valid streams for the decoder.
fn patch_chunk(bytes: &[u8], kind: &[u8; 4], mutate: impl Fn(&[u8]) -> Vec<u8>) -> Vec<u8> {
    let mut out = Vec::with_capacity(bytes.len());
    out.extend_from_slice(&bytes[..8]);
    let mut rest = &bytes[8..];
    while rest.len() >= 12 {
        let len = u32::from_be_bytes(rest[..4].try_into().unwrap()) as usize;
        let (chunk, next) = rest.split_at(12 + len);
        if &chunk[4..8] == &kind[..] {
            let data = mutate(&chunk[8..chunk.len() - 4]);
            let mut rebuilt = Vec::with_capacity(12 + data.len());
            rebuilt.extend_from_slice(&(data.len() as u32).to_be_bytes());
            rebuilt.extend_from_slice(kind);
            rebuilt.extend_from_slice(&data);
            rebuilt.extend_from_slice(
                &crc32(&[kind.as_slice(), data.as_slice()].concat()).to_be_bytes(),
            );
            out.extend_from_slice(&rebuilt);
        } else {
            out.extend_from_slice(chunk);
        }
        rest = next;
    }
    out
}
fn corrupt_chunk_crc(bytes: &[u8], kind: &[u8; 4], index: usize) -> Vec<u8> {
    let mut out = bytes.to_vec();
    let mut rest = &mut out[8..];
    while rest.len() >= 12 {
        let len = u32::from_be_bytes(rest[..4].try_into().unwrap()) as usize;
        if &rest[4..8] == &kind[..] {
            let end = 12 + len;
            rest[end - 4 + index % 4] ^= 0xff;
            return out;
        }
        rest = &mut rest[12 + len..];
    }
    out
}
fn png_bytes_of(data_uri: &str) -> Vec<u8> {
    base64::engine::general_purpose::STANDARD
        .decode(data_uri.split_once(',').unwrap().1)
        .unwrap()
}
fn corrupted_band_uri(bytes: Vec<u8>) -> String {
    format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    )
}
type BandGolden = (&'static str, u32, u32, bool, usize, u64);
fn band_golden_cases() -> Vec<(&'static str, String, Option<ColorSettings>, Vec<(u32, u32)>)> {
    let managed = Some(ColorSettings::default());
    let mut cases: Vec<(&'static str, String, Option<ColorSettings>, Vec<(u32, u32)>)> = vec![
        (
            "rgb-61x43",
            uri(61, 43, png::ColorType::Rgb),
            None,
            vec![
                (0, 43),
                (0, 20),
                (20, 23),
                (7, 1),
                (42, 1),
                (30, 5),
                (5, 5),
                (0, 43),
            ],
        ),
        (
            "rgb-61x43-managed",
            uri(61, 43, png::ColorType::Rgb),
            managed,
            vec![(0, 43)],
        ),
        (
            "rgba-64x1",
            uri(64, 1, png::ColorType::Rgba),
            managed,
            vec![(0, 1)],
        ),
        (
            "rgb-33x97",
            uri(33, 97, png::ColorType::Rgb),
            None,
            vec![
                (0, 32),
                (32, 32),
                (64, 33),
                (10, 1),
                (96, 1),
                (80, 9),
                (20, 13),
                (0, 10),
            ],
        ),
        (
            "rgba-7x130",
            uri(7, 130, png::ColorType::Rgba),
            managed,
            vec![
                (0, 64),
                (64, 64),
                (128, 2),
                (65, 1),
                (129, 1),
                (0, 1),
                (65, 2),
            ],
        ),
        (
            "rgba-517x3",
            uri(517, 3, png::ColorType::Rgba),
            None,
            vec![(1, 1), (0, 3), (2, 1)],
        ),
        (
            "gray-9x4",
            uri(9, 4, png::ColorType::Grayscale),
            managed,
            vec![(0, 2)],
        ),
        (
            "grayalpha-11x6",
            uri(11, 6, png::ColorType::GrayscaleAlpha),
            managed,
            vec![(2, 3)],
        ),
        (
            "gray-9x4-null",
            uri(9, 4, png::ColorType::Grayscale),
            None,
            vec![(0, 4)],
        ),
    ];
    // The same fixture rebuilt chunk by chunk must decode like the original.
    let base = png_bytes_of(&uri(40, 30, png::ColorType::Rgba));
    cases.push((
        "rebuilt-valid",
        corrupted_band_uri(base.clone()),
        managed,
        vec![(0, 15), (10, 10), (25, 5)],
    ));
    cases.push((
        "crc-ihdr",
        corrupted_band_uri(corrupt_chunk_crc(&base, b"IHDR", 0)),
        managed,
        vec![(0, 15), (10, 10), (25, 5), (0, 15)],
    ));
    cases.push((
        "crc-idat",
        corrupted_band_uri(corrupt_chunk_crc(&base, b"IDAT", 1)),
        managed,
        vec![(0, 15), (10, 10), (25, 5), (0, 15)],
    ));
    cases.push((
        "crc-iend",
        corrupted_band_uri(corrupt_chunk_crc(&base, b"IEND", 2)),
        managed,
        vec![(0, 15), (10, 10), (25, 5), (0, 15)],
    ));
    let trailing = {
        let mut bytes = base.clone();
        let mut chunk = Vec::new();
        chunk.extend_from_slice(&5u32.to_be_bytes());
        chunk.extend_from_slice(b"tEXt");
        chunk.extend_from_slice(b"k\x00v");
        chunk.extend_from_slice(&crc32(b"tEXtk\x00v").to_be_bytes());
        let last_crc_byte = chunk.len() - 1;
        chunk[last_crc_byte] ^= 0xff;
        bytes.extend_from_slice(&chunk);
        bytes
    };
    cases.push((
        "trailing-text-bad-crc",
        corrupted_band_uri(trailing),
        managed,
        vec![(0, 15), (10, 10), (25, 5), (0, 15)],
    ));
    let mut truncated_iend = base.clone();
    truncated_iend.truncate(truncated_iend.len() - 12);
    cases.push((
        "truncated-iend",
        corrupted_band_uri(truncated_iend),
        managed,
        vec![(0, 15), (10, 10), (25, 5), (0, 15)],
    ));
    let mut truncated_idat = base.clone();
    truncated_idat.truncate(truncated_idat.len() * 7 / 10);
    cases.push((
        "truncated-idat",
        corrupted_band_uri(truncated_idat),
        managed,
        vec![(0, 15), (10, 10), (25, 5), (0, 15)],
    ));
    cases.push((
        "trailing-garbage",
        corrupted_band_uri({
            let mut bytes = base.clone();
            bytes.extend_from_slice(&[0xab; 16]);
            bytes
        }),
        managed,
        vec![(0, 15), (10, 10), (25, 5), (0, 15)],
    ));
    // IHDR declares 40 columns while the IDAT carries 20-column rows.
    let narrow = png_bytes_of(&uri(20, 30, png::ColorType::Rgba));
    let idat = {
        let mut data = Vec::new();
        let mut rest = &narrow[8..];
        while rest.len() >= 12 {
            let len = u32::from_be_bytes(rest[..4].try_into().unwrap()) as usize;
            if &rest[4..8] == &b"IDAT"[..] {
                data.extend_from_slice(&rest[8..8 + len]);
            }
            rest = &rest[12 + len..];
        }
        data
    };
    let widened = patch_chunk(&base, b"IHDR", |header| {
        let mut patched = header.to_vec();
        patched[..4].copy_from_slice(&40u32.to_be_bytes());
        patched
    });
    cases.push((
        "row-width-40-vs-20",
        corrupted_band_uri(patch_chunk(&widened, b"IDAT", |_| idat.clone())),
        managed,
        vec![(0, 15), (10, 10), (25, 5), (0, 15)],
    ));
    cases
}
fn compute_band_golden_rows() -> Vec<BandGolden> {
    let mut rows = Vec::new();
    for (label, data, settings, bands) in band_golden_cases() {
        for (y, h) in bands {
            let read = Decoder::new(&data, settings).and_then(|mut decoder| {
                decoder
                    .straight_srgb8_band(y, h)
                    .map(|band| (band.len(), fnv1a(&band)))
            });
            rows.push(match read {
                Ok((len, hash)) => (label, y, h, true, len, hash),
                Err(_) => (label, y, h, false, 0, 0),
            });
        }
    }
    rows
}
/// Golden bytes and accept/reject results recorded on the unmodified
/// decoder of origin/main 4f9caaff5. Band reads must stay bit-identical
/// and every source keeps its recorded accept/reject result on every
/// read, before and after any change.
#[test]
fn band_reads_keep_baseline_bytes_and_rejections() {
    let expected: Vec<BandGolden> = vec![
        ("rgb-61x43", 0, 43, true, 10492, 0x2497abddc623bb5d),
        ("rgb-61x43", 0, 20, true, 4880, 0x0dec176f2b2e8c6d),
        ("rgb-61x43", 20, 23, true, 5612, 0x2613e4ee2d8da145),
        ("rgb-61x43", 7, 1, true, 244, 0x84665097e7189809),
        ("rgb-61x43", 42, 1, true, 244, 0x88a9137210f22cae),
        ("rgb-61x43", 30, 5, true, 1220, 0x67c4d9d12a61be2e),
        ("rgb-61x43", 5, 5, true, 1220, 0xf13502fd8fd5a6af),
        ("rgb-61x43", 0, 43, true, 10492, 0x2497abddc623bb5d),
        ("rgb-61x43-managed", 0, 43, true, 10492, 0x2497abddc623bb5d),
        ("rgba-64x1", 0, 1, true, 256, 0x59e920a873368325),
        ("rgb-33x97", 0, 32, true, 4224, 0x25c21760a4f1f3e5),
        ("rgb-33x97", 32, 32, true, 4224, 0x6cef1080928192e5),
        ("rgb-33x97", 64, 33, true, 4356, 0xa830e4b39aeaf7a0),
        ("rgb-33x97", 10, 1, true, 132, 0xe73b91751c0a58ca),
        ("rgb-33x97", 96, 1, true, 132, 0xc1b172e61f6c5a60),
        ("rgb-33x97", 80, 9, true, 1188, 0xcd14b9f95030aa20),
        ("rgb-33x97", 20, 13, true, 1716, 0xadd5a089283ef3b8),
        ("rgb-33x97", 0, 10, true, 1320, 0xf6a245b633182cda),
        ("rgba-7x130", 0, 64, true, 1792, 0x2c6705d99d30c325),
        ("rgba-7x130", 64, 64, true, 1792, 0x2c6705d99d30c325),
        ("rgba-7x130", 128, 2, true, 56, 0xa8e6bbdb51cb9145),
        ("rgba-7x130", 65, 1, true, 28, 0x9119d5584ae47461),
        ("rgba-7x130", 129, 1, true, 28, 0x9119d5584ae47461),
        ("rgba-7x130", 0, 1, true, 28, 0xcc18c08ca9382109),
        ("rgba-7x130", 65, 2, true, 56, 0x2805e4f614004a25),
        ("rgba-517x3", 1, 1, true, 2068, 0x1c41f0a9cf242ae1),
        ("rgba-517x3", 0, 3, true, 6204, 0x2c7ccbdd7256ef09),
        ("rgba-517x3", 2, 1, true, 2068, 0x92ac08562746c129),
        ("gray-9x4", 0, 2, true, 0, 0xcbf29ce484222325),
        ("grayalpha-11x6", 2, 3, true, 0, 0xcbf29ce484222325),
        ("gray-9x4-null", 0, 4, true, 144, 0x1610f2eb0b0fe0dd),
        ("rebuilt-valid", 0, 15, true, 2400, 0x337518e0d68d4e65),
        ("rebuilt-valid", 10, 10, true, 1600, 0xc04f2fdf21270225),
        ("rebuilt-valid", 25, 5, true, 800, 0xf57d55c10548a665),
        ("crc-ihdr", 0, 15, false, 0, 0x0000000000000000),
        ("crc-ihdr", 10, 10, false, 0, 0x0000000000000000),
        ("crc-ihdr", 25, 5, false, 0, 0x0000000000000000),
        ("crc-ihdr", 0, 15, false, 0, 0x0000000000000000),
        ("crc-idat", 0, 15, false, 0, 0x0000000000000000),
        ("crc-idat", 10, 10, false, 0, 0x0000000000000000),
        ("crc-idat", 25, 5, false, 0, 0x0000000000000000),
        ("crc-idat", 0, 15, false, 0, 0x0000000000000000),
        ("crc-iend", 0, 15, false, 0, 0x0000000000000000),
        ("crc-iend", 10, 10, false, 0, 0x0000000000000000),
        ("crc-iend", 25, 5, false, 0, 0x0000000000000000),
        ("crc-iend", 0, 15, false, 0, 0x0000000000000000),
        (
            "trailing-text-bad-crc",
            0,
            15,
            true,
            2400,
            0x337518e0d68d4e65,
        ),
        (
            "trailing-text-bad-crc",
            10,
            10,
            true,
            1600,
            0xc04f2fdf21270225,
        ),
        (
            "trailing-text-bad-crc",
            25,
            5,
            true,
            800,
            0xf57d55c10548a665,
        ),
        (
            "trailing-text-bad-crc",
            0,
            15,
            true,
            2400,
            0x337518e0d68d4e65,
        ),
        ("truncated-iend", 0, 15, false, 0, 0x0000000000000000),
        ("truncated-iend", 10, 10, false, 0, 0x0000000000000000),
        ("truncated-iend", 25, 5, false, 0, 0x0000000000000000),
        ("truncated-iend", 0, 15, false, 0, 0x0000000000000000),
        ("truncated-idat", 0, 15, false, 0, 0x0000000000000000),
        ("truncated-idat", 10, 10, false, 0, 0x0000000000000000),
        ("truncated-idat", 25, 5, false, 0, 0x0000000000000000),
        ("truncated-idat", 0, 15, false, 0, 0x0000000000000000),
        ("trailing-garbage", 0, 15, true, 2400, 0x337518e0d68d4e65),
        ("trailing-garbage", 10, 10, true, 1600, 0xc04f2fdf21270225),
        ("trailing-garbage", 25, 5, true, 800, 0xf57d55c10548a665),
        ("trailing-garbage", 0, 15, true, 2400, 0x337518e0d68d4e65),
        ("row-width-40-vs-20", 0, 15, false, 0, 0x0000000000000000),
        ("row-width-40-vs-20", 10, 10, false, 0, 0x0000000000000000),
        ("row-width-40-vs-20", 25, 5, false, 0, 0x0000000000000000),
        ("row-width-40-vs-20", 0, 15, false, 0, 0x0000000000000000),
    ];
    let computed = compute_band_golden_rows();
    assert_eq!(computed.len(), expected.len(), "golden table size");
    for (index, (actual, expected)) in computed.iter().zip(&expected).enumerate() {
        assert_eq!(
            actual, expected,
            "golden row {index} ({:?} band {}+{})",
            expected.0, expected.1, expected.2
        );
    }
}
/// A recorded source lets later reads inflate only through the band's last
/// row while every returned byte stays identical to the full validated
/// decode. Parallel test runs may evict the single memo entry between
/// reads, so byte identity is asserted on every read and the row count is
/// confirmed through a single-threaded pass of this module.
#[test]
fn certified_source_bytes_stay_identical_and_inflate_only_through_the_band() {
    let data = uri(33, 17, png::ColorType::Rgb);
    let settings = ColorSettings::default();
    let mut reference = Decoder::new(&data, Some(settings)).unwrap();
    let full = reference.straight_srgb8().unwrap();
    assert_eq!(full.len(), 33 * 17 * 4);
    let band_slice = |y: usize, h: usize| &full[y * 33 * 4..(y + h) * 33 * 4];
    let mut hits = 0;
    for _ in 0..8 {
        let mut decoder = Decoder::new(&data, Some(settings)).unwrap();
        assert_eq!(
            decoder.straight_srgb8_band(6, 5).unwrap()[..],
            band_slice(6, 5)[..]
        );
        if decoder.rows_inflated_last_band() == 11 {
            hits += 1;
        } else {
            assert_eq!(decoder.rows_inflated_last_band(), 17);
        }
    }
    assert!(hits > 0, "no read hit the certified source memo");
}
#[test]
fn straight_srgb8_band_and_window_match_decoder_window_bits() {
    for color in [
        png::ColorType::Grayscale,
        png::ColorType::GrayscaleAlpha,
        png::ColorType::Rgb,
        png::ColorType::Rgba,
    ] {
        let input = uri(31, 23, color);
        for settings_json in [
            "null",
            &serde_json::to_string(&ColorSettings::default()).unwrap(),
        ] {
            let reference = Decoder::from_settings_json(&input, settings_json)
                .unwrap()
                .window(5, 7, 13, 9)
                .unwrap();
            let band = Decoder::from_settings_json(&input, settings_json)
                .unwrap()
                .straight_srgb8_band(4, 15)
                .unwrap();
            if settings_json != "null"
                && !matches!(color, png::ColorType::Rgb | png::ColorType::Rgba)
            {
                assert!(band.is_empty());
                continue;
            }
            assert_eq!(band.len(), 31 * 15 * 4);
            let actual = srgb8_band_window(&band, 31, 15, 5, 3, 13, 9, settings_json).unwrap();
            assert_eq!(
                actual.into_iter().map(f32::to_bits).collect::<Vec<_>>(),
                reference.into_iter().map(f32::to_bits).collect::<Vec<_>>(),
            );
        }
    }
}
#[test]
fn linear_grid_matches_next_rows_bits_with_duplicate_and_unsorted_taps() {
    let xs = [0u32, 1, 1, 2, 19, 18, 30];
    let ys = [22u32, 21, 5, 5, 6, 0];
    for color in [
        png::ColorType::Grayscale,
        png::ColorType::GrayscaleAlpha,
        png::ColorType::Rgb,
        png::ColorType::Rgba,
    ] {
        let input = uri(31, 23, color);
        for settings_json in [
            "null",
            &serde_json::to_string(&ColorSettings::default()).unwrap(),
        ] {
            let mut full_dec = Decoder::from_settings_json(&input, settings_json).unwrap();
            let mut full = Vec::new();
            loop {
                let part = full_dec.next_rows().unwrap();
                if part.is_empty() {
                    break;
                }
                full.extend(part);
            }
            let mut expected = Vec::with_capacity(xs.len() * ys.len() * 4);
            for &y in &ys {
                for &x in &xs {
                    let at = (y as usize * 31 + x as usize) * 4;
                    expected.extend_from_slice(&full[at..at + 4]);
                }
            }
            let actual = Decoder::from_settings_json(&input, settings_json)
                .unwrap()
                .linear_grid(&xs, &ys)
                .unwrap();
            assert_eq!(
                actual.into_iter().map(f32::to_bits).collect::<Vec<_>>(),
                expected.into_iter().map(f32::to_bits).collect::<Vec<_>>(),
            );
        }
    }
}

fn uri_with_samples(width: u32, height: u32, color: png::ColorType, samples: &[u8]) -> String {
    let mut bytes = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut bytes, width, height);
        encoder.set_color(color);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().unwrap();
        writer.write_image_data(samples).unwrap();
    }
    format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    )
}

fn deterministic_png_samples(seed: u32, len: usize) -> Vec<u8> {
    let mut state = seed;
    (0..len)
        .map(|_| {
            state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (state >> 24) as u8
        })
        .collect()
}

fn float_bits(values: &[f32]) -> Vec<u32> {
    values.iter().map(|value| value.to_bits()).collect()
}

/// Independent reference: the full float decode plus the untouched
/// `WorkingTransform::apply` and the same premultiplication the decoder does
/// after its transform.
fn working_transform_reference(data_uri: &str, settings: ColorSettings) -> Vec<f32> {
    let bytes = png_bytes_of(data_uri);
    let mut image = image::load_from_memory_with_format(&bytes, image::ImageFormat::Png)
        .unwrap()
        .into_rgba32f();
    image_color::WorkingTransform::new(settings, None, None)
        .unwrap()
        .apply(&mut image)
        .unwrap();
    for pixel in image.pixels_mut() {
        pixel.0 = Pixel::rgba(pixel[0], pixel[1], pixel[2], pixel[3]).0;
    }
    image.into_raw()
}

fn srgb8_lut_fixtures() -> Vec<(&'static str, String, u32, u32, png::ColorType)> {
    let gray_ramp: Vec<u8> = (0..=255).collect();
    let gray = uri_with_samples(256, 1, png::ColorType::Grayscale, &gray_ramp);
    let mut alpha_ramp = Vec::with_capacity(256 * 4);
    for value in 0..=255u8 {
        alpha_ramp.extend_from_slice(&[255 - value, 128, value, value]);
    }
    let alpha = uri_with_samples(256, 1, png::ColorType::Rgba, &alpha_ramp);
    let mut rgba_gray_ramp = Vec::with_capacity(256 * 4);
    for value in 0..=255u8 {
        rgba_gray_ramp.extend_from_slice(&[value, value, value, 255]);
    }
    let rgba_gray = uri_with_samples(256, 1, png::ColorType::Rgba, &rgba_gray_ramp);
    let rgb = uri_with_samples(
        37,
        19,
        png::ColorType::Rgb,
        &deterministic_png_samples(0x9e37_79b9, 37 * 19 * 3),
    );
    let rgba = uri_with_samples(
        29,
        23,
        png::ColorType::Rgba,
        &deterministic_png_samples(0x85eb_ca6b, 29 * 23 * 4),
    );
    let gray_alpha = uri_with_samples(
        41,
        7,
        png::ColorType::GrayscaleAlpha,
        &deterministic_png_samples(0xc2b2_ae35, 41 * 7 * 2),
    );
    let wide = uri_with_samples(
        1025,
        257,
        png::ColorType::Rgb,
        &deterministic_png_samples(0x27d4_eb2f, 1025 * 257 * 3),
    );
    vec![
        ("gray-256-ramp", gray, 256, 1, png::ColorType::Grayscale),
        ("rgba-256-alpha-ramp", alpha, 256, 1, png::ColorType::Rgba),
        (
            "rgba-256-gray-ramp",
            rgba_gray,
            256,
            1,
            png::ColorType::Rgba,
        ),
        ("rgb-37x19", rgb, 37, 19, png::ColorType::Rgb),
        ("rgba-29x23", rgba, 29, 23, png::ColorType::Rgba),
        (
            "grayalpha-41x7",
            gray_alpha,
            41,
            7,
            png::ColorType::GrayscaleAlpha,
        ),
        (
            "rgb-1025x257-multistrip",
            wide,
            1025,
            257,
            png::ColorType::Rgb,
        ),
    ]
}

#[test]
fn managed_srgb8_lut_matches_working_transform_bits_for_non_encoded_p3_settings() {
    let settings_list = [
        ColorSettings::default(),
        ColorSettings {
            document_space: ColorSpace::Srgb,
            reference_white_nits: 250.,
            peak_luminance_nits: 1600.,
            compositing_space: None,
        },
        ColorSettings {
            document_space: ColorSpace::DisplayP3,
            reference_white_nits: 80.,
            peak_luminance_nits: 4000.,
            compositing_space: None,
        },
    ];
    for (label, data, width, height, color) in srgb8_lut_fixtures() {
        for settings in settings_list {
            assert!(!settings.uses_encoded_p3());
            assert!(settings.validate().is_ok());
            let reference = working_transform_reference(&data, settings);
            assert_eq!(reference.len(), (width * height * 4) as usize);

            // Full row stream: the wide fixture crosses a ROW_PIXELS strip
            // boundary, the remaining fixtures vary channel layouts/strides.
            let mut decoder = Decoder::new(&data, Some(settings)).unwrap();
            // `image` converts RGB/RGBA8 to RGBA32F with `v / 255.0`, which
            // matches the table; its CICP fallback for grayscale expands with
            // `v * (1.0 / 255.0)` and can differ by one f32 ulp, so those
            // channels must keep the working transform path.
            assert_eq!(
                decoder.managed_srgb8_lut_eligible(),
                matches!(color, png::ColorType::Rgb | png::ColorType::Rgba),
                "{label}"
            );
            let mut actual = Vec::new();
            loop {
                let part = decoder.next_rows().unwrap();
                if part.is_empty() {
                    break;
                }
                assert!(part.len() <= ROW_PIXELS * 4);
                actual.extend(part);
            }
            assert_eq!(
                float_bits(&actual),
                float_bits(&reference),
                "next_rows {label} {settings:?}"
            );

            // A sub-window away from the origin.
            let ww = width.min(13);
            let wh = height.min(9);
            let wx = (width - ww) / 2;
            let wy = (height - wh) / 2;
            let window = Decoder::new(&data, Some(settings))
                .unwrap()
                .window(wx, wy, ww, wh)
                .unwrap();
            let mut window_reference = Vec::new();
            for row in wy..wy + wh {
                let at = ((row * width + wx) * 4) as usize;
                window_reference.extend_from_slice(&reference[at..at + ww as usize * 4]);
            }
            assert_eq!(
                float_bits(&window),
                float_bits(&window_reference),
                "window {label} {settings:?}"
            );

            // Sparse grid in an unsorted row/column order.
            let xs = [width - 1, 0, width / 2];
            let ys = [height - 1, 0, height / 2];
            let grid = Decoder::new(&data, Some(settings))
                .unwrap()
                .linear_grid(&xs, &ys)
                .unwrap();
            let mut grid_reference = Vec::new();
            for &y in &ys {
                for &x in &xs {
                    let at = ((y * width + x) * 4) as usize;
                    grid_reference.extend_from_slice(&reference[at..at + 4]);
                }
            }
            assert_eq!(
                float_bits(&grid),
                float_bits(&grid_reference),
                "linear_grid {label} {settings:?}"
            );

            // The straight-band path only accepts RGB/RGBA sRGB documents;
            // its existing gate must stay in place for non-sRGB documents.
            if matches!(color, png::ColorType::Rgb | png::ColorType::Rgba) {
                if settings.document_space == ColorSpace::Srgb {
                    let band_y = wy.saturating_sub(2);
                    let band_h = (wh + 4).min(height - band_y);
                    let band = Decoder::new(&data, Some(settings))
                        .unwrap()
                        .straight_srgb8_band(band_y, band_h)
                        .unwrap();
                    assert_eq!(band.len(), width as usize * band_h as usize * 4);
                    let settings_json = serde_json::to_string(&settings).unwrap();
                    let band_window = srgb8_band_window(
                        &band,
                        width,
                        band_h,
                        wx,
                        wy - band_y,
                        ww,
                        wh,
                        &settings_json,
                    )
                    .unwrap();
                    assert_eq!(
                        float_bits(&band_window),
                        float_bits(&window_reference),
                        "band window {label} {settings:?}"
                    );
                } else {
                    let band = Decoder::new(&data, Some(settings))
                        .unwrap()
                        .straight_srgb8_band(0, 1)
                        .unwrap();
                    assert!(band.is_empty());
                }
            }
        }
    }
}

#[test]
fn encoded_p3_rows_stay_on_the_working_transform_path() {
    let samples = deterministic_png_samples(0x1234_5678, 31 * 17 * 4);
    let data = uri_with_samples(31, 17, png::ColorType::Rgba, &samples);
    let settings = ColorSettings {
        document_space: ColorSpace::DisplayP3,
        compositing_space: Some(ColorSpace::DisplayP3),
        ..Default::default()
    };
    assert!(settings.uses_encoded_p3());
    let reference = working_transform_reference(&data, settings);

    let mut decoder = Decoder::new(&data, Some(settings)).unwrap();
    assert!(!decoder.managed_srgb8_lut_eligible());
    let mut actual = Vec::new();
    loop {
        let part = decoder.next_rows().unwrap();
        if part.is_empty() {
            break;
        }
        actual.extend(part);
    }
    assert_eq!(float_bits(&actual), float_bits(&reference));

    let window = Decoder::new(&data, Some(settings))
        .unwrap()
        .window(3, 2, 11, 7)
        .unwrap();
    let mut window_reference = Vec::new();
    for row in 2..9 {
        let at = ((row * 31 + 3) * 4) as usize;
        window_reference.extend_from_slice(&reference[at..at + 11 * 4]);
    }
    assert_eq!(float_bits(&window), float_bits(&window_reference));

    // A per-channel LUT would discard the encoded-P3 cross-channel matrix;
    // the real path must not produce those words.
    let [rgb, alpha] = srgb8_channels();
    let mut per_channel = Vec::new();
    for sample in samples.chunks_exact(4) {
        per_channel.extend_from_slice(
            &Pixel::rgba(
                rgb[sample[0] as usize],
                rgb[sample[1] as usize],
                rgb[sample[2] as usize],
                alpha[sample[3] as usize],
            )
            .0,
        );
    }
    assert_ne!(float_bits(&actual), float_bits(&per_channel));

    // The band helpers reject encoded-P3 settings rather than returning LUT
    // words or a straight sRGB band.
    assert!(
        Decoder::new(&data, Some(settings))
            .unwrap()
            .straight_srgb8_band(0, 1)
            .unwrap()
            .is_empty()
    );
    let settings_json = serde_json::to_string(&settings).unwrap();
    assert!(srgb8_band_window(&[0; 16], 2, 2, 0, 0, 2, 2, &settings_json).is_err());
}
