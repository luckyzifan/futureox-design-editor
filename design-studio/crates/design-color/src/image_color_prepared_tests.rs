use super::*;

fn legacy_to_working(
    image: &mut Rgba32FImage,
    settings: ColorSettings,
    space: Option<ColorSpace>,
    icc: Option<&[u8]>,
) -> Result<(), String> {
    if space.is_none()
        && let Some(icc) = icc
    {
        use moxcms::{
            ColorProfile, DataColorSpace, Layout, ParsingOptions, ToneReprCurve, TransformOptions,
        };
        let source = ColorProfile::new_from_slice_with_options(
            icc,
            ParsingOptions {
                max_profile_size: 4 * 1024 * 1024,
                max_allowed_clut_size: 4 * 1024 * 1024,
                max_allowed_trc_size: 40000,
            },
        )
        .map_err(|e| format!("Invalid ICC profile: {e}"))?;
        if source.color_space != DataColorSpace::Rgb {
            return Err("ICC source must be RGB; CMYK/Gray need a matching decoder layout".into());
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
        let transform = source
            .create_transform_f32(
                Layout::Rgba,
                &target,
                Layout::Rgba,
                TransformOptions {
                    prefer_fixed_point: false,
                    allow_extended_range_rgb_xyz: true,
                    ..Default::default()
                },
            )
            .map_err(|e| format!("Unsupported ICC transform: {e}"))?;
        let stride = image.width() as usize * 4;
        let mut row = vec![0_f32; stride];
        for pixels in image.as_mut().chunks_exact_mut(stride) {
            transform
                .transform(pixels, &mut row)
                .map_err(|e| e.to_string())?;
            pixels.copy_from_slice(&row);
        }
    } else {
        for p in image.pixels_mut() {
            let rgb = settings.to_working(
                [f64::from(p[0]), f64::from(p[1]), f64::from(p[2])],
                space.unwrap_or(ColorSpace::Srgb),
            );
            for i in 0..3 {
                p[i] = rgb[i] as f32;
            }
        }
    }
    if image
        .as_raw()
        .iter()
        .any(|v| !v.is_finite() || v.abs() > 65504.)
    {
        return Err("Decoded image exceeds finite float16 color range".into());
    }
    Ok(())
}

#[test]
fn prepared_colour_matches_original_float_bits_and_reuses_icc() {
    let settings = ColorSettings::default();
    let icc = moxcms::ColorProfile::new_display_p3().encode().unwrap();
    let samples = vec![0., 0.01, 0.5, 0.25, 1., 0.75, 0.125, 1., -0., 0.2, 0.9, 0.];
    for space in [
        None,
        Some(ColorSpace::Srgb),
        Some(ColorSpace::DisplayP3),
        Some(ColorSpace::LinearSrgb),
        Some(ColorSpace::Pq),
        Some(ColorSpace::Hlg),
    ] {
        for profile in [None, Some(icc.as_slice())] {
            let start = icc_preparations();
            let mut prepared = WorkingTransform::new(settings, space, profile).unwrap();
            for _ in 0..3 {
                let mut expected = Rgba32FImage::from_raw(3, 1, samples.clone()).unwrap();
                let mut actual = expected.clone();
                legacy_to_working(&mut expected, settings, space, profile).unwrap();
                prepared.apply(&mut actual).unwrap();
                assert_eq!(
                    actual
                        .as_raw()
                        .iter()
                        .map(|v| v.to_bits())
                        .collect::<Vec<_>>(),
                    expected
                        .as_raw()
                        .iter()
                        .map(|v| v.to_bits())
                        .collect::<Vec<_>>()
                );
            }
            assert_eq!(
                icc_preparations() - start,
                usize::from(space.is_none() && profile.is_some())
            );
        }
    }
}
#[test]
fn prepared_colour_keeps_profile_precedence_and_invalid_sample_failures() {
    let settings = ColorSettings::default();
    assert!(WorkingTransform::new(settings, None, Some(b"invalid")).is_err());
    assert!(WorkingTransform::new(settings, Some(ColorSpace::Srgb), Some(b"invalid")).is_ok());
    for value in [f32::NAN, f32::INFINITY, 100000.] {
        let mut a = Rgba32FImage::from_raw(1, 1, vec![value, 0., 0., 1.]).unwrap();
        let mut b = a.clone();
        assert_eq!(
            legacy_to_working(&mut a, settings, Some(ColorSpace::LinearSrgb), None).unwrap_err(),
            WorkingTransform::new(settings, Some(ColorSpace::LinearSrgb), None)
                .unwrap()
                .apply(&mut b)
                .unwrap_err()
        );
    }
}

#[test]
fn display_p3_icc_preserves_negative_extended_srgb_without_nan() {
    let settings = ColorSettings::default();
    let icc = moxcms::ColorProfile::new_display_p3().encode().unwrap();
    let mut image =
        Rgba32FImage::from_raw(2, 1, vec![1.0, 0.0, 0.0, 1.0, 0.0, 1.0, 0.0, 1.0]).unwrap();
    let mut prepared = WorkingTransform::new(settings, None, Some(icc.as_slice())).unwrap();
    prepared.apply(&mut image).unwrap();
    let raw = image.as_raw();
    assert!(
        raw.iter().all(|v| v.is_finite()),
        "wide-gamut ICC output must be finite: {raw:?}"
    );
    assert!(
        raw[0] > 1.0 && raw[1] < 0.0 && raw[4] < 0.0 && raw[5] > 1.0,
        "expected extended linear sRGB primaries: {raw:?}"
    );
}

#[test]
fn pure_gamma_icc_zero_channel_does_not_produce_nan() {
    let settings = ColorSettings::default();
    let mut profile = moxcms::ColorProfile::new_srgb();
    profile.cicp = None;
    let gamma_1_8 = Some(moxcms::ToneReprCurve::Lut(vec![461]));
    profile.red_trc = gamma_1_8.clone();
    profile.green_trc = gamma_1_8.clone();
    profile.blue_trc = gamma_1_8;
    let icc = profile.encode().unwrap();
    let mut image = Rgba32FImage::from_raw(
        4,
        1,
        vec![
            0.0, 0.0, 0.0, 1.0, 1.0, 0.0, 0.0, 1.0, 0.5, 0.5, 0.5, 1.0, 1.0, 1.0, 1.0, 1.0,
        ],
    )
    .unwrap();
    let mut prepared = WorkingTransform::new(settings, None, Some(icc.as_slice())).unwrap();
    prepared.apply(&mut image).unwrap();
    let raw = image.as_raw();
    assert!(
        raw.iter().all(|v| v.is_finite()),
        "pure-gamma ICC output must be finite: {raw:?}"
    );
    assert_eq!(&raw[0..4], &[0.0, 0.0, 0.0, 1.0]);
}

#[test]
fn gray_gamma_icc_decodes_cleanly_while_cmyk_icc_fails_closed() {
    let settings = ColorSettings::default();
    let mut gray_profile = moxcms::ColorProfile::new_gray_with_gamma(2.2);
    gray_profile.cicp = None;
    let gray_icc = gray_profile.encode().unwrap();
    let mut image = Rgba32FImage::from_raw(
        3,
        1,
        vec![0.0, 0.0, 0.0, 1.0, 0.5, 0.5, 0.5, 0.5, 1.0, 1.0, 1.0, 0.25],
    )
    .unwrap();
    let mut prepared = WorkingTransform::new(settings, None, Some(gray_icc.as_slice())).unwrap();
    prepared.apply(&mut image).unwrap();
    let raw = image.as_raw();
    assert!(
        raw.iter().all(|v| v.is_finite()),
        "gray ICC output must be finite: {raw:?}"
    );
    assert_eq!(&raw[0..4], &[0.0, 0.0, 0.0, 1.0]);
    // 0.5^2.2 ≈ 0.2176 across R,G,B with alpha preserved at 0.5.
    assert!((raw[4] - 0.2176).abs() < 0.02, "gray 0.5 -> {raw:?}");
    assert!((raw[4] - raw[5]).abs() < 1e-4 && (raw[5] - raw[6]).abs() < 1e-4);
    assert_eq!(raw[7], 0.5);
    assert!((raw[8] - 1.0).abs() < 1e-3 && raw[11] == 0.25);

    // Pure-gamma Lut(vec![563]) (2.2 in 8.8 fixed point, like macOS Generic Gray Gamma 2.2).
    gray_profile.gray_trc = Some(moxcms::ToneReprCurve::Lut(vec![563]));
    let gray_lut_icc = gray_profile.encode().unwrap();
    let mut image2 =
        Rgba32FImage::from_raw(2, 1, vec![0.0, 0.0, 0.0, 1.0, 0.5, 0.5, 0.5, 0.75]).unwrap();
    WorkingTransform::new(settings, None, Some(gray_lut_icc.as_slice()))
        .unwrap()
        .apply(&mut image2)
        .unwrap();
    assert_eq!(&image2.as_raw()[0..4], &[0.0, 0.0, 0.0, 1.0]);
    assert!((image2.as_raw()[4] - 0.2176).abs() < 0.02 && image2.as_raw()[7] == 0.75);

    // CMYK ICC on an RGB float WorkingTransform still fails closed explicitly.
    let mut cmyk = moxcms::ColorProfile::new_srgb().encode().unwrap();
    cmyk[16..20].copy_from_slice(b"CMYK");
    assert!(WorkingTransform::new(settings, None, Some(cmyk.as_slice())).is_err());
}

/// Build a self-contained valid ICC v2 CMYK -> XYZ A2B0 profile whose CLUT maps
/// CMYK ink coverage distinctly from naive `(1-C)(1-K)` so tests prove real ICC
/// color management ran instead of naive CMYK->RGB.
fn synthetic_cmyk_icc_profile() -> Vec<u8> {
    use moxcms::{
        ColorProfile, DataColorSpace, LutDataType, LutStore, LutType, LutWarehouse, Matrix3d,
    };
    let srgb = ColorProfile::new_srgb();
    let m = srgb.rgb_to_xyz_matrix();
    // 2x2x2x2 CLUT (16 nodes x 3 XYZ channels) in ICC u1Fixed15Number (u16, 1.0 = 32768).
    // Deliberately apply print-like dot-gain/gamut compression on Cyan (1,0,0,0) -> (0.0, 0.62, 0.85)
    // and K=1 (0,0,0,1) -> dark charcoal (0.02, 0.02, 0.02) rather than pure #00FFFF / #000000.
    let mut clut = Vec::with_capacity(16 * 3);
    for c in [0u8, 1] {
        for mm in [0u8, 1] {
            for y in [0u8, 1] {
                for k in [0u8, 1] {
                    let (r, g, b) = match (c, mm, y, k) {
                        (0, 0, 0, 0) => (1.0, 1.0, 1.0),    // paper white
                        (0, 0, 0, 1) => (0.02, 0.02, 0.02), // print black (K=100%)
                        (1, 0, 0, 0) => (0.0, 0.35, 0.72),  // print cyan (linear)
                        (0, 1, 1, 0) => (0.68, 0.02, 0.02), // print red (M+Y, linear)
                        _ => {
                            let cf = f64::from(c);
                            let mf = f64::from(mm);
                            let yf = f64::from(y);
                            let kf = f64::from(k);
                            (
                                ((1.0 - cf) * (1.0 - kf)).powf(2.2),
                                ((1.0 - mf) * (1.0 - kf)).powf(2.2),
                                ((1.0 - yf) * (1.0 - kf)).powf(2.2),
                            )
                        }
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
    let identity2 = vec![0u16, 65535];
    let lut = LutDataType {
        num_input_channels: 4,
        num_output_channels: 3,
        num_clut_grid_points: 2,
        matrix: Matrix3d::IDENTITY,
        num_input_table_entries: 2,
        num_output_table_entries: 2,
        input_table: LutStore::Store16(
            [
                identity2.clone(),
                identity2.clone(),
                identity2.clone(),
                identity2.clone(),
            ]
            .concat(),
        ),
        clut_table: LutStore::Store16(clut),
        output_table: LutStore::Store16([identity2.clone(), identity2.clone(), identity2].concat()),
        lut_type: LutType::Lut16,
    };
    let mut profile = ColorProfile::default();
    profile.color_space = DataColorSpace::Cmyk;
    profile.pcs = DataColorSpace::Xyz;
    profile.lut_a_to_b_perceptual = Some(LutWarehouse::Lut(lut));
    profile.encode().unwrap()
}

/// Lossless baseline 4-component 4x2 Adobe CMYK or YCCK JPEG for a constant
/// 4-channel sample value, with optional ICC APP2 and EXIF APP1 segments.
fn build_solid_4ch_jpeg(
    raw_channels: [u8; 4],
    adobe_transform: u8,
    icc: Option<&[u8]>,
    exif: Option<&[u8]>,
) -> Vec<u8> {
    let mut out = vec![0xFF, 0xD8];
    // Adobe APP14 segment: "Adobe\0", version=100, flags0=0, flags1=0, transform (0=CMYK, 2=YCCK).
    out.extend_from_slice(&[
        0xFF,
        0xEE,
        0x00,
        0x0E,
        b'A',
        b'd',
        b'o',
        b'b',
        b'e',
        0x00,
        0x64,
        0x00,
        0x00,
        0x00,
        0x00,
        adobe_transform,
    ]);
    if let Some(exif_bytes) = exif {
        let len = (2 + exif_bytes.len()) as u16;
        out.extend_from_slice(&[0xFF, 0xE1]);
        out.extend_from_slice(&len.to_be_bytes());
        out.extend_from_slice(exif_bytes);
    }
    if let Some(icc_bytes) = icc {
        let chunk_max = 65500usize;
        let chunks: Vec<&[u8]> = icc_bytes.chunks(chunk_max).collect();
        let total = chunks.len() as u8;
        for (idx, chunk) in chunks.iter().enumerate() {
            let len = (2 + 14 + chunk.len()) as u16;
            out.extend_from_slice(&[0xFF, 0xE2]);
            out.extend_from_slice(&len.to_be_bytes());
            out.extend_from_slice(b"ICC_PROFILE\0");
            out.push((idx + 1) as u8);
            out.push(total);
            out.extend_from_slice(chunk);
        }
    }
    // DQT: table 0, precision 0 (8-bit). Q[0] = 8 so DC coeff 8*(v-128) quantizes exactly to v-128.
    out.extend_from_slice(&[0xFF, 0xDB, 0x00, 0x43, 0x00, 8]);
    out.extend(std::iter::repeat_n(1u8, 63));
    // SOF0: 8-bit, height=2, width=4, 4 components (1..=4), 1x1 sampling, quant table 0.
    out.extend_from_slice(&[
        0xFF, 0xC0, 0x00, 20, 8, 0, 2, 0, 4, 4, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0, 4, 0x11, 0,
    ]);
    // DHT DC table 0: Annex K luminance DC Huffman table (categories 0..=11).
    let dc_bits: [u8; 16] = [0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0];
    let dc_vals: [u8; 12] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    out.extend_from_slice(&[0xFF, 0xC4, 0x00, (2 + 1 + 16 + dc_vals.len()) as u8, 0x00]);
    out.extend_from_slice(&dc_bits);
    out.extend_from_slice(&dc_vals);
    // DHT AC table 0: minimal 1-symbol table mapping 0x00 (EOB) -> 1-bit code `0`.
    let ac_bits: [u8; 16] = [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    out.extend_from_slice(&[0xFF, 0xC4, 0x00, (2 + 1 + 16 + 1) as u8, 0x10]);
    out.extend_from_slice(&ac_bits);
    out.push(0x00);
    // SOS: 4 components, DC=0 / AC=0.
    out.extend_from_slice(&[
        0xFF, 0xDA, 0x00, 14, 4, 1, 0x00, 2, 0x00, 3, 0x00, 4, 0x00, 0, 63, 0,
    ]);
    // Standard Annex K DC Huffman codes for categories 0..=8: (code, bit_len).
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
    let mut push_bits = |val: u16, len: u8, dst: &mut Vec<u8>| {
        bit_buf = (bit_buf << len) | u32::from(val);
        bit_len += len;
        while bit_len >= 8 {
            bit_len -= 8;
            let byte = ((bit_buf >> bit_len) & 0xFF) as u8;
            dst.push(byte);
            if byte == 0xFF {
                dst.push(0x00);
            }
        }
    };
    for ch in raw_channels {
        let diff = i32::from(ch) - 128;
        let abs = diff.unsigned_abs();
        let cat = if abs == 0 {
            0usize
        } else {
            (32 - abs.leading_zeros()) as usize
        };
        let (code, clen) = DC_CODES[cat];
        push_bits(code, clen, &mut out);
        if cat > 0 {
            let bits = if diff >= 0 {
                diff as u16
            } else {
                (((1i32 << cat) - 1) + diff) as u16
            };
            push_bits(bits, cat as u8, &mut out);
        }
        // AC EOB (`0`, 1 bit).
        push_bits(0, 1, &mut out);
    }
    drop(push_bits);
    if bit_len > 0 {
        let pad = 8 - bit_len;
        bit_buf = (bit_buf << pad) | u32::from((1u16 << pad) - 1);
        let byte = (bit_buf & 0xFF) as u8;
        out.push(byte);
        if byte == 0xFF {
            out.push(0x00);
        }
    }
    out.extend_from_slice(&[0xFF, 0xD9]);
    out
}

#[test]
fn cmyk_and_ycck_jpegs_with_cmyk_icc_decode_accurately_into_working_space() {
    let icc = synthetic_cmyk_icc_profile();
    let settings = ColorSettings::default();

    // 1. Adobe CMYK (transform=0, inverted channels) Cyan ink (C=255, M=0, Y=0, K=0) -> raw [0, 255, 255, 255].
    let cmyk_cyan_jpg = build_solid_4ch_jpeg([0, 255, 255, 255], 0, Some(&icc), None);
    let decoded = decode_cmyk_icc_jpeg(
        &cmyk_cyan_jpg,
        settings,
        8192,
        8192,
        320 * 1024 * 1024,
        |w, h| {
            assert_eq!((w, h), (4, 2));
            Ok(())
        },
    )
    .unwrap()
    .expect("CMYK ICC JPEG must take CMYK ICC pipeline");
    assert_eq!(decoded.dimensions(), (4, 2));
    let px = decoded.get_pixel(0, 0).0;
    // Matches synthetic profile's print cyan (0.0, 0.35, 0.72), NOT naive electric cyan (0.0, 1.0, 1.0)!
    assert!(px[0].abs() < 0.03, "cyan R={px:?}");
    assert!((px[1] - 0.35).abs() < 0.04, "cyan G={px:?}");
    assert!((px[2] - 0.72).abs() < 0.04, "cyan B={px:?}");
    assert_eq!(px[3], 1.0);

    // 2. Adobe CMYK K=100% (C=0, M=0, Y=0, K=255) -> raw [255, 255, 255, 0].
    let cmyk_k_jpg = build_solid_4ch_jpeg([255, 255, 255, 0], 0, Some(&icc), None);
    let decoded_k = decode_cmyk_icc_jpeg(
        &cmyk_k_jpg,
        settings,
        8192,
        8192,
        320 * 1024 * 1024,
        |_, _| Ok(()),
    )
    .unwrap()
    .unwrap();
    let kpx = decoded_k.get_pixel(0, 0).0;
    assert!(
        (kpx[0] - 0.02).abs() < 0.02
            && (kpx[1] - 0.02).abs() < 0.02
            && (kpx[2] - 0.02).abs() < 0.02,
        "K=100% -> {kpx:?}"
    );

    // 3. Adobe YCCK (transform=2): White (C=0,M=0,Y=0,K=0) -> Y=0, Cb=128, Cr=128, K_inv=255.
    let ycck_white_jpg = build_solid_4ch_jpeg([0, 128, 128, 255], 2, Some(&icc), None);
    let decoded_ycck = decode_cmyk_icc_jpeg(
        &ycck_white_jpg,
        settings,
        8192,
        8192,
        320 * 1024 * 1024,
        |_, _| Ok(()),
    )
    .unwrap()
    .unwrap();
    let wpx = decoded_ycck.get_pixel(0, 0).0;
    assert!(
        (wpx[0] - 1.0).abs() < 0.02 && (wpx[1] - 1.0).abs() < 0.02 && (wpx[2] - 1.0).abs() < 0.02,
        "YCCK white -> {wpx:?}"
    );

    // 4. EXIF Orientation=6 swaps 4x2 -> 2x4 cleanly.
    let exif6 = b"Exif\0\0MM\0\x2a\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0\x06\0\0\0\0\0\0";
    let oriented_jpg = build_solid_4ch_jpeg([0, 255, 255, 255], 0, Some(&icc), Some(exif6));
    let oriented = decode_cmyk_icc_jpeg(
        &oriented_jpg,
        settings,
        8192,
        8192,
        320 * 1024 * 1024,
        |_, _| Ok(()),
    )
    .unwrap()
    .unwrap();
    assert_eq!(oriented.dimensions(), (2, 4));

    // 5. Untagged CMYK JPEG returns Ok(None) so standard decoder keeps working.
    let untagged = build_solid_4ch_jpeg([255, 0, 0, 255], 0, None, None);
    assert!(
        decode_cmyk_icc_jpeg(
            &untagged,
            settings,
            8192,
            8192,
            320 * 1024 * 1024,
            |_, _| Ok(())
        )
        .unwrap()
        .is_none()
    );

    // 6. Negative controls: RGB ICC attached to a CMYK JPEG fails closed; corrupt ICC fails closed.
    let rgb_icc = moxcms::ColorProfile::new_srgb().encode().unwrap();
    let mismatched = build_solid_4ch_jpeg([0, 255, 255, 255], 0, Some(&rgb_icc), None);
    assert!(
        decode_cmyk_icc_jpeg(
            &mismatched,
            settings,
            8192,
            8192,
            320 * 1024 * 1024,
            |_, _| Ok(())
        )
        .unwrap_err()
        .contains("ICC source must be CMYK")
    );
    let corrupt_icc =
        build_solid_4ch_jpeg([0, 255, 255, 255], 0, Some(b"not an icc profile"), None);
    assert!(
        decode_cmyk_icc_jpeg(
            &corrupt_icc,
            settings,
            8192,
            8192,
            320 * 1024 * 1024,
            |_, _| Ok(())
        )
        .unwrap_err()
        .contains("Invalid ICC profile")
    );

    // 7. Cross-check against real macOS Generic CMYK Profile when available on host.
    if let Ok(generic_cmyk) =
        std::fs::read("/System/Library/ColorSync/Profiles/Generic CMYK Profile.icc")
    {
        // Red (C=0, M=255, Y=255, K=0) -> Adobe raw [255, 0, 0, 255].
        let real_red_jpg = build_solid_4ch_jpeg([255, 0, 0, 255], 0, Some(&generic_cmyk), None);
        let lin = decode_cmyk_icc_jpeg(
            &real_red_jpg,
            settings,
            8192,
            8192,
            320 * 1024 * 1024,
            |_, _| Ok(()),
        )
        .unwrap()
        .unwrap();
        let p = lin.get_pixel(0, 0).0;
        let srgb =
            [0, 1, 2].map(|c| (srgb_encode(f64::from(p[c])).clamp(0., 1.) * 255.).round() as i32);
        // PIL / LittleCMS reference oracle for Generic CMYK Profile (0,255,255,0) -> (216, 36, 43).
        assert!(
            (srgb[0] - 216).abs() <= 4 && (srgb[1] - 36).abs() <= 4 && (srgb[2] - 43).abs() <= 4,
            "Generic CMYK Profile red sRGB={srgb:?} (expected ~[216, 36, 43])"
        );
    }
}

#[test]
fn parallel_working_transform_matches_serial_bits_for_large_images_and_icc() {
    use crate::scanline_parallel::ForceSerial;
    let width = 1024u32;
    let height = 256u32;
    let mut samples = Vec::with_capacity(width as usize * height as usize * 4);
    let mut state = 0x9e37_79b9u32;
    for _ in 0..width as usize * height as usize {
        let mut next = || {
            state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            (state >> 24) as u8
        };
        samples.extend_from_slice(&[
            f32::from(next()) / 255.,
            f32::from(next()) / 255.,
            f32::from(next()) / 255.,
            f32::from(next()) / 255.,
        ]);
    }
    let settings = ColorSettings::default();
    let p3 = moxcms::ColorProfile::new_display_p3().encode().unwrap();
    let mut gray_profile = moxcms::ColorProfile::new_gray_with_gamma(2.2);
    gray_profile.cicp = None;
    let gray = gray_profile.encode().unwrap();
    let mut encoded_p3 = settings;
    encoded_p3.document_space = ColorSpace::DisplayP3;
    encoded_p3.compositing_space = Some(ColorSpace::DisplayP3);
    let cases = [
        (None, ColorSpace::Srgb),
        (None, ColorSpace::DisplayP3),
        (None, ColorSpace::LinearSrgb),
        (None, ColorSpace::Rec2020),
        (Some(p3.as_slice()), ColorSpace::Srgb),
        (Some(gray.as_slice()), ColorSpace::Srgb),
    ];
    for settings in [settings, encoded_p3] {
        for (profile, space) in cases {
            let (transform_space, icc) = match profile {
                Some(profile) => (None, Some(profile)),
                None => (Some(space), None),
            };
            let base = Rgba32FImage::from_raw(width, height, samples.clone()).unwrap();
            let mut serial = base.clone();
            {
                let _force = ForceSerial::new();
                WorkingTransform::new(settings, transform_space, icc)
                    .unwrap()
                    .apply(&mut serial)
                    .unwrap();
            }
            let mut parallel = base;
            WorkingTransform::new(settings, transform_space, icc)
                .unwrap()
                .apply(&mut parallel)
                .unwrap();
            assert_eq!(
                parallel
                    .as_raw()
                    .iter()
                    .map(|v| v.to_bits())
                    .collect::<Vec<_>>(),
                serial
                    .as_raw()
                    .iter()
                    .map(|v| v.to_bits())
                    .collect::<Vec<_>>(),
                "profile={} space={space:?}",
                profile.is_some()
            );
        }
    }
}
