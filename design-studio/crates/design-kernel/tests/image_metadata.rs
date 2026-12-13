use base64::Engine as _;
use futureox_design_kernel::{Engine, RenderOptions, color::ColorSettings};
use serde_json::{Value, json};
const JPEG: &[u8] = include_bytes!("../../../../testing/fixtures/design/io/orientation-6.jpg");
const P3: &[u8] = include_bytes!("../../../../testing/fixtures/design/io/display-p3-mid-icc.png");
fn uri(mime: &str, bytes: &[u8]) -> String {
    format!(
        "data:{mime};base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    )
}
fn document(uri: &str, width: u32, height: u32) -> Value {
    json!({"schemaVersion":4,"id":"d","name":"Image metadata","pages":[
        {"id":"p","name":"Page","children":["image"],"background":"#ffffff"}],
        "nodes":{"image":{"id":"image","kind":"rectangle","width":width,"height":height,
            "fills":[{"kind":"image","image":uri,"color":"#ffffff","fit":"stretch"}]}}})
}
fn options(width: u32, height: u32) -> RenderOptions {
    serde_json::from_value(
        json!({"pageId":"p","width":width,"height":height,"transparent":true,
        "grid":false,"view":{"x":0,"y":0,"zoom":1},"rasterProfile":"analytic"}),
    )
    .unwrap()
}
#[test]
fn all_exif_orientations_share_the_same_decoded_size_and_pixel_coordinates() {
    // Only the metadata tag changes; compressed source pixels remain identical.
    let raw = image::load_from_memory(JPEG).unwrap().to_rgba8();
    assert_eq!(raw.dimensions(), (8, 4));
    let marker = [0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, 0x06];
    let at = JPEG
        .windows(marker.len())
        .position(|bytes| bytes == marker)
        .unwrap();
    for orientation in 1_u16..=8 {
        let mut source = JPEG.to_vec();
        source[at + 8..at + 10].copy_from_slice(&orientation.to_be_bytes());
        let uri = uri("image/jpeg", &source);
        let (w, h) = if orientation >= 5 { (4, 8) } else { (8, 4) };
        let mut expected = Vec::new();
        for y in 0..h {
            for x in 0..w {
                let (sx, sy) = match orientation {
                    1 => (x, y),
                    2 => (7 - x, y),
                    3 => (7 - x, 3 - y),
                    4 => (x, 3 - y),
                    5 => (y, x),
                    6 => (y, 3 - x),
                    7 => (7 - y, 3 - x),
                    8 => (7 - y, x),
                    _ => unreachable!(),
                };
                expected.extend(raw.get_pixel(sx, sy).0);
            }
        }
        let doc = document(&uri, w, h);
        let mut engine = Engine::new();
        engine.load_document(&doc.to_string()).unwrap();
        let decoded = engine.image_data(&uri).unwrap();
        assert_eq!(
            (decoded.rect.w, decoded.rect.h),
            (w, h),
            "orientation {orientation}"
        );
        assert_eq!(
            decoded.rgba8(decoded.rect),
            expected,
            "decoded orientation {orientation}"
        );
        assert_eq!(
            engine.render(&options(w, h)).unwrap(),
            expected,
            "rendered orientation {orientation}"
        );
        assert_eq!(
            doc["nodes"]["image"]["fills"][0]["image"], uri,
            "source asset bytes retained"
        );
    }
}
#[test]
fn tagged_p3_in_sdr_uses_the_existing_color_transform_before_byte_storage() {
    let uri = uri("image/png", P3);
    let mut doc = document(&uri, 4, 4);
    let mut sdr = Engine::new();
    sdr.load_document(&doc.to_string()).unwrap();
    let pixels = sdr.render(&options(4, 4)).unwrap();
    assert_eq!(
        &pixels[..4],
        &[32, 130, 197, 255],
        "independent Chromium sRGB canvas readback"
    );
    doc["colorManagement"] = serde_json::to_value(ColorSettings::default()).unwrap();
    let mut managed = Engine::new();
    managed.load_document(&doc.to_string()).unwrap();
    let settings = ColorSettings::default();
    let expected: Vec<_> = managed
        .render_linear(&options(4, 4))
        .unwrap()
        .into_iter()
        .flat_map(|p| {
            settings
                .output(p, Default::default())
                .map(|v| (v.clamp(0., 1.) * 255.).round_ties_even() as u8)
        })
        .collect();
    assert_eq!(pixels, expected);
}
#[test]
fn malformed_icc_is_not_silently_ignored_in_an_sdr_document() {
    let mut info = png::Info::with_size(1, 1);
    info.color_type = png::ColorType::Rgba;
    info.bit_depth = png::BitDepth::Eight;
    info.icc_profile = Some(std::borrow::Cow::Borrowed(b"not a valid ICC profile"));
    let mut encoded = Vec::new();
    {
        let mut writer = png::Encoder::with_info(&mut encoded, info)
            .unwrap()
            .write_header()
            .unwrap();
        writer.write_image_data(&[64, 128, 192, 255]).unwrap();
        writer.finish().unwrap();
    }
    let uri = uri("image/png", &encoded);
    let mut engine = Engine::new();
    engine
        .load_document(&document(&uri, 1, 1).to_string())
        .unwrap();
    assert!(
        engine
            .image_data(&uri)
            .err()
            .expect("malformed ICC must fail")
            .contains("ICC")
    );
}
#[test]
fn hdr_png_requires_managed_color_and_retains_highlights_when_enabled() {
    for bytes in [
        include_bytes!(
            "../../../../frontend/design-client/public/color-fixtures/pq-highlights.png"
        )
        .as_slice(),
        include_bytes!(
            "../../../../frontend/design-client/public/color-fixtures/hlg-highlights.png"
        )
        .as_slice(),
    ] {
        let uri = uri("image/png", bytes);
        let mut doc = document(&uri, 4, 4);
        let mut engine = Engine::new();
        engine.load_document(&doc.to_string()).unwrap();
        assert!(
            engine
                .image_data(&uri)
                .err()
                .expect("unmanaged HDR must fail")
                .contains("color-managed")
        );
        doc["colorManagement"] = serde_json::to_value(ColorSettings::default()).unwrap();
        engine.load_document(&doc.to_string()).unwrap();
        let decoded = engine.image_data(&uri).unwrap();
        assert!(decoded.pixels.iter().any(|pixel| pixel.0[0] > 1.0));
    }
}

#[test]
fn malformed_exif_in_real_jpeg_fails_decode_and_render() {
    let marker = [0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, 0x06];
    let at = JPEG
        .windows(marker.len())
        .position(|bytes| bytes == marker)
        .unwrap();
    let tiff = JPEG
        .windows(6)
        .position(|bytes| bytes == b"Exif\0\0")
        .unwrap()
        + 6;
    for name in ["orientation-0", "orientation-9", "bad-tiff-magic"] {
        let mut bytes = JPEG.to_vec();
        match name {
            "orientation-0" => bytes[at + 9] = 0,
            "orientation-9" => bytes[at + 9] = 9,
            _ => bytes[tiff + 3] = 43,
        }
        let uri = uri("image/jpeg", &bytes);
        let mut engine = Engine::new();
        engine
            .load_document(&document(&uri, 8, 4).to_string())
            .unwrap();
        assert!(
            engine
                .image_data(&uri)
                .err()
                .expect("invalid EXIF must fail")
                .contains("EXIF"),
            "{name}"
        );
        assert!(
            engine.render(&options(8, 4)).unwrap_err().contains("EXIF"),
            "{name}"
        );
    }
}

#[test]
fn jpeg_or_webp_disguised_as_png_is_rejected_at_admission() {
    let mut engine = Engine::new();
    // JPEG bytes declared with `data:image/png;base64,` must fail closed.
    let jpeg_as_png = uri("image/png", JPEG);
    let err = engine
        .image_data(&jpeg_as_png)
        .err()
        .expect("JPEG bytes declared as PNG must be rejected");
    assert!(err.contains("do not match the declared type"), "{err}");

    // Minimal WebP header declared as PNG must also fail closed.
    let fake_webp = b"RIFF\x1a\x00\x00\x00WEBPVP8 \x0e\x00\x00\x00\x30\x01\x00\x9d\x01\x2a\x01\x00\x01\x00\x00\x00\x00\x00";
    let webp_as_png = uri("image/png", fake_webp);
    let err = engine
        .image_data(&webp_as_png)
        .err()
        .expect("WebP bytes declared as PNG must be rejected");
    assert!(err.contains("do not match the declared type"), "{err}");

    // PNG bytes declared as JPEG must also fail closed.
    let png_as_jpeg = uri("image/jpeg", P3);
    let err = engine
        .image_data(&png_as_jpeg)
        .err()
        .expect("PNG bytes declared as JPEG must be rejected");
    assert!(err.contains("do not match the declared type"), "{err}");
}

#[test]
fn cmyk_jpeg_with_cmyk_icc_imports_and_renders_in_sdr_and_managed_documents() {
    use moxcms::{
        ColorProfile, DataColorSpace, LutDataType, LutStore, LutType, LutWarehouse, Matrix3d,
    };
    let srgb = ColorProfile::new_srgb();
    let m = srgb.rgb_to_xyz_matrix();
    let mut clut = Vec::with_capacity(16 * 3);
    for c in [0u8, 1] {
        for mm in [0u8, 1] {
            for y in [0u8, 1] {
                for k in [0u8, 1] {
                    let (r, g, b) = match (c, mm, y, k) {
                        (0, 0, 0, 0) => (1.0, 1.0, 1.0),
                        (0, 1, 1, 0) => (0.68, 0.02, 0.02),
                        (1, 0, 0, 0) => (0.0, 0.35, 0.72),
                        _ => (0.02, 0.02, 0.02),
                    };
                    let x = m.v[0][0] * r + m.v[0][1] * g + m.v[0][2] * b;
                    let yy = m.v[1][0] * r + m.v[1][1] * g + m.v[1][2] * b;
                    let z = m.v[2][0] * r + m.v[2][1] * g + m.v[2][2] * b;
                    for val in [x, yy, z] {
                        clut.push((val * 32768.0).round().clamp(0.0, 65535.0) as u16);
                    }
                }
            }
        }
    }
    let id2 = vec![0u16, 65535];
    let lut = LutDataType {
        num_input_channels: 4,
        num_output_channels: 3,
        num_clut_grid_points: 2,
        matrix: Matrix3d::IDENTITY,
        num_input_table_entries: 2,
        num_output_table_entries: 2,
        input_table: LutStore::Store16(
            [id2.clone(), id2.clone(), id2.clone(), id2.clone()].concat(),
        ),
        clut_table: LutStore::Store16(clut),
        output_table: LutStore::Store16([id2.clone(), id2.clone(), id2].concat()),
        lut_type: LutType::Lut16,
    };
    let mut profile = ColorProfile::default();
    profile.color_space = DataColorSpace::Cmyk;
    profile.pcs = DataColorSpace::Xyz;
    profile.lut_a_to_b_perceptual = Some(LutWarehouse::Lut(lut));
    let icc = profile.encode().unwrap();

    // 4x2 Adobe CMYK JPEG for Red ink (C=0, M=255, Y=255, K=0 -> inverted raw [255, 0, 0, 255]).
    let mut jpg = vec![
        0xFF, 0xD8, 0xFF, 0xEE, 0x00, 0x0E, b'A', b'd', b'o', b'b', b'e', 0, 100, 0, 0, 0, 0, 0,
    ];
    let icc_len = (2 + 14 + icc.len()) as u16;
    jpg.extend_from_slice(&[0xFF, 0xE2]);
    jpg.extend_from_slice(&icc_len.to_be_bytes());
    jpg.extend_from_slice(b"ICC_PROFILE\0\x01\x01");
    jpg.extend_from_slice(&icc);
    jpg.extend_from_slice(&[0xFF, 0xDB, 0x00, 0x43, 0x00, 8]);
    jpg.extend(std::iter::repeat_n(1u8, 63));
    jpg.extend_from_slice(&[
        0xFF, 0xC0, 0x00, 20, 8, 0, 2, 0, 4, 4, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0, 4, 0x11, 0,
    ]);
    let dc_bits = [0u8, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0];
    let dc_vals = [0u8, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    jpg.extend_from_slice(&[0xFF, 0xC4, 0x00, 31, 0x00]);
    jpg.extend_from_slice(&dc_bits);
    jpg.extend_from_slice(&dc_vals);
    let ac_bits = [1u8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    jpg.extend_from_slice(&[0xFF, 0xC4, 0x00, 20, 0x10]);
    jpg.extend_from_slice(&ac_bits);
    jpg.push(0x00);
    jpg.extend_from_slice(&[0xFF, 0xDA, 0x00, 14, 4, 1, 0, 2, 0, 3, 0, 4, 0, 0, 63, 0]);
    const DC_CODES: [(u16, u8); 9] = [
        (0b00, 2),
        (0b010, 3),
        (0b011, 3),
        (0b100, 3),
        (0b101, 3),
        (0b110, 3),
        (0b1110, 4),
        (0b11110, 5),
        (0b111110, 6),
    ];
    let mut bit_buf = 0u32;
    let mut bit_len = 0u8;
    for ch in [255u8, 0, 0, 255] {
        let diff = i32::from(ch) - 128;
        let abs = diff.unsigned_abs();
        let cat = if abs == 0 {
            0
        } else {
            (32 - abs.leading_zeros()) as usize
        };
        let (code, clen) = DC_CODES[cat];
        bit_buf = (bit_buf << clen) | u32::from(code);
        bit_len += clen;
        if cat > 0 {
            let bits = if diff >= 0 {
                diff as u16
            } else {
                (((1i32 << cat) - 1) + diff) as u16
            };
            bit_buf = (bit_buf << cat) | u32::from(bits);
            bit_len += cat as u8;
        }
        bit_buf <<= 1; // AC EOB (`0`)
        bit_len += 1;
        while bit_len >= 8 {
            bit_len -= 8;
            let byte = ((bit_buf >> bit_len) & 0xFF) as u8;
            jpg.push(byte);
            if byte == 0xFF {
                jpg.push(0x00);
            }
        }
    }
    if bit_len > 0 {
        let pad = 8 - bit_len;
        let byte = (((bit_buf << pad) | u32::from((1u16 << pad) - 1)) & 0xFF) as u8;
        jpg.push(byte);
        if byte == 0xFF {
            jpg.push(0x00);
        }
    }
    jpg.extend_from_slice(&[0xFF, 0xD9]);

    let data_uri = uri("image/jpeg", &jpg);
    let mut doc = document(&data_uri, 4, 2);

    // Unmanaged SDR document: decodes and renders print red (linear 0.68 -> sRGB ~215), NOT naive 255!
    let mut sdr = Engine::new();
    sdr.load_document(&doc.to_string()).unwrap();
    let sdr_img = sdr.image_data(&data_uri).unwrap();
    assert_eq!((sdr_img.rect.w, sdr_img.rect.h), (4, 2));
    let rendered = sdr.render(&options(4, 2)).unwrap();
    assert!(
        rendered[0] >= 205
            && rendered[0] <= 225
            && rendered[1] >= 25
            && rendered[1] <= 55
            && rendered[3] == 255,
        "CMYK ICC SDR rendered pixel={:?}",
        &rendered[..4]
    );

    // Color-managed document: preserves exact linear working values.
    doc["colorManagement"] = serde_json::to_value(ColorSettings::default()).unwrap();
    let mut managed = Engine::new();
    managed.load_document(&doc.to_string()).unwrap();
    let linear = managed.render_linear(&options(4, 2)).unwrap();
    assert!(
        (linear[0].0[0] - 0.68).abs() < 0.04
            && (linear[0].0[1] - 0.02).abs() < 0.02
            && linear[0].0[3] == 1.0,
        "CMYK ICC managed linear pixel={:?}",
        linear[0]
    );
}
