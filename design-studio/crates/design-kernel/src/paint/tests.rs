use super::*;

#[test]
fn linear_gradient_spread_methods_wrap_and_reflect_parameters() {
    assert_eq!(spread_parameter(0.25, GradientSpread::Pad), 0.25);
    assert_eq!(spread_parameter(1.25, GradientSpread::Pad), 1.);
    assert_eq!(spread_parameter(-0.25, GradientSpread::Pad), 0.);
    assert_eq!(spread_parameter(-1.25, GradientSpread::Repeat), 0.75);
    assert_eq!(spread_parameter(1., GradientSpread::Repeat), 0.);
    assert!((spread_parameter(1.225, GradientSpread::Repeat) - 0.225).abs() < 1e-12);
    assert_eq!(spread_parameter(-1.25, GradientSpread::Reflect), 0.75);
    assert!((spread_parameter(1.225, GradientSpread::Reflect) - 0.775).abs() < 1e-12);
    assert_eq!(spread_parameter(-0.25, GradientSpread::Reflect), 0.25);
    assert_eq!(spread_parameter(2., GradientSpread::Reflect), 0.);
    let paint: Paint = serde_json::from_value(serde_json::json!({
        "kind": "linear",
        "color": "#000000",
        "angle": 0,
        "spreadMethod": "repeat",
        "stops": [{"offset": 0, "color": "#000000"}, {"offset": 1, "color": "#ffffff"}]
    }))
    .unwrap();
    assert!(
        crate::fixed_gradient::FixedGradient::new(
            &paint,
            Transform([1., 0., 0., 1., 0., 0.]),
            [10., 10.],
            Rect::new(0, 0, 10, 10),
        )
        .unwrap()
        .is_none(),
        "non-pad spread must use the unclamped parameter path"
    );
}

fn fields_match_dense(
    rect: Rect,
    matrix: Transform,
    size: [f64; 2],
    image: [u32; 2],
    paint: &Paint,
    sample: Option<usize>,
    origin: [i32; 2],
) {
    let dense =
        image_sampling_grid_placed(rect, matrix, size, image, paint, sample, 0, origin).unwrap();
    let field = image_sampling_field_with_sketch_sampling(
        rect, matrix, size, image, paint, sample, 0, origin, false, None,
    )
    .unwrap();
    assert_eq!(
        field.get(3),
        Some(&-1.),
        "separable bitmap drag must keep compact axes"
    );
    let span = rect.w.max(rect.h) as usize;
    assert_eq!(field.len(), span * 8);
    assert!(field.len() < dense.len());
    for y in 0..rect.h as usize {
        for x in 0..rect.w as usize {
            let pixel = &dense[(y * rect.w as usize + x) * 4..][..4];
            let ax = &field[x * 4..][..4];
            let ay = &field[(span + y) * 4..][..4];
            assert_eq!((ax[3], ay[3]), (-1., -1.));
            if ax[2] == 0. || ay[2] == 0. {
                assert_eq!(pixel, [-2., -2., 0., 0.], "x={x} y={y}");
            } else {
                assert_eq!(pixel[0].to_bits(), ax[0].to_bits(), "cell x {x},{y}");
                assert_eq!(pixel[1].to_bits(), ay[0].to_bits(), "cell y {x},{y}");
                assert_eq!(pixel[2].to_bits(), ax[1].to_bits(), "frac x {x},{y}");
                assert_eq!(pixel[3].to_bits(), ay[1].to_bits(), "frac y {x},{y}");
            }
        }
    }
}

#[test]
fn large_bitmap_drag_field_matches_dense_grid() {
    let stretch: Paint = serde_json::from_value(serde_json::json!(
        {"kind":"image","fit":"stretch","color":"#ffffff"}
    ))
    .unwrap();
    let contain: Paint = serde_json::from_value(serde_json::json!(
        {"kind":"image","fit":"contain","color":"#ffffff"}
    ))
    .unwrap();
    let rect = Rect::new(17, 9, 960, 540);
    let matrix = Transform([1., 0., 0., 1., 17.25, 9.5]);
    let size = [960., 540.];
    let image = [2048, 1536];
    fields_match_dense(rect, matrix, size, image, &stretch, Some(0), [0, 0]);
    fields_match_dense(rect, matrix, size, image, &stretch, Some(2), [4, 7]);
    fields_match_dense(
        Rect::new(3, 5, 180, 140),
        Transform([1., 0., 0., 1., 3.125, 5.375]),
        [180., 140.],
        [64, 96],
        &contain,
        Some(1),
        [0, 0],
    );
    let base = image_sampling_field_with_sketch_sampling(
        rect,
        matrix,
        size,
        image,
        &stretch,
        Some(0),
        0,
        [0, 0],
        false,
        None,
    )
    .unwrap();
    let translated = image_sampling_field_with_sketch_sampling(
        Rect::new(18, 11, 960, 540),
        Transform([1., 0., 0., 1., 18.25, 11.5]),
        size,
        image,
        &stretch,
        Some(0),
        0,
        [0, 0],
        false,
        None,
    )
    .unwrap();
    assert_eq!(
        translated, base,
        "integer device translation keeps local bitmap addresses"
    );
    let fractional = image_sampling_field_with_sketch_sampling(
        rect,
        Transform([1., 0., 0., 1., 17.4, 9.5]),
        size,
        image,
        &stretch,
        Some(0),
        0,
        [0, 0],
        false,
        None,
    )
    .unwrap();
    assert_ne!(fractional, base);
    let rotated = Transform([0.6, 0.8, -0.8, 0.6, 4., 6.]);
    let small = Rect::new(0, 0, 12, 10);
    let dense = image_sampling_grid_with_sketch_sampling(
        small,
        rotated,
        [12., 10.],
        [32, 24],
        &stretch,
        Some(1),
        0,
        [0, 0],
        false,
        None,
    )
    .unwrap();
    let field = image_sampling_field_with_sketch_sampling(
        small,
        rotated,
        [12., 10.],
        [32, 24],
        &stretch,
        Some(1),
        0,
        [0, 0],
        false,
        None,
    )
    .unwrap();
    assert_eq!(field, dense);
    assert_ne!(field.get(3), Some(&-1.));
}

#[test]
fn motion_bitmap_phase_keeps_native_replicated_stripe_taps_in_both_fields() {
    let paint: Paint = serde_json::from_value(serde_json::json!({
        "kind":"image","fit":"stretch","color":"#000000"
    }))
    .unwrap();
    for scale in [1, 2] {
        let x = scale * 128;
        let rect = Rect::new(x, scale * 96, 4, 3);
        let s = f64::from(scale);
        let matrix = Transform([s, 0., 0., s, 96. * s + 0.25, 64. * s + 0.375]);
        let args = (
            rect,
            matrix,
            [64., 64.],
            [64, 64],
            &paint,
            None,
            0,
            [0, 0],
            true,
            Some(0),
        );
        let (r, m, size, source, paint, phase, level, origin, sketch, axis) = args;
        let grid = image_sampling_grid_with_sketch_sampling(
            r, m, size, source, paint, phase, level, origin, sketch, axis,
        )
        .unwrap();
        let axes = image_sampling_axes_with_sketch_sampling(
            r, m, size, source, paint, phase, level, origin, sketch, axis,
        )
        .unwrap();
        // The quarter-device-pixel control places 7/8 of the stripe in
        // the first sample and 1/8 beyond the trailing edge, at both DPIs.
        assert_eq!([grid[0], grid[2]], [31., 0.875]);
        for i in 0..4 {
            assert_eq!(
                [grid[i * 4], grid[i * 4 + 2]],
                [axes[i * 4], axes[i * 4 + 1]]
            );
        }
        let trail = scale as usize * 4;
        assert_eq!([grid[trail], grid[trail + 2]], [32., 0.875]);
    }
}

#[test]
fn affine_image_grid_matches_the_coordinate_point_chain() {
    let paints = [
        serde_json::json!({"kind":"image","fit":"stretch","color":"#ffffff"}),
        serde_json::json!({"kind":"image","fit":"stretch","color":"#ffffff","transform":[2.0,0.0,0.0,2.0,-0.45,-0.3]}),
        serde_json::json!({"kind":"image","fit":"cover","color":"#ffffff"}),
        serde_json::json!({"kind":"image","fit":"contain","color":"#ffffff"}),
        serde_json::json!({"kind":"image","fit":"stretch","color":"#ffffff","transform":[1.2,-0.15,0.2,0.9,0.05,-0.1]}),
    ];
    let matrices = [
        Transform([1., 0., 0., 1., 48.35, 36.125]),
        Transform([
            0.9902680687415704,
            0.13917310096006544,
            -0.13917310096006544,
            0.9902680687415704,
            151.2,
            92.8,
        ]),
        Transform([-0., 1., -1., 0., 20.5, -4.25]),
        Transform([1.5, 0., 0., 0.75, -12.125, 7.875]),
    ];
    let rects = [
        Rect::new(2, -3, 48, 36),
        Rect::new(54, 26, 96, 70),
        Rect::new(0, 0, 1, 1),
        Rect::new(-8, 4, 17, 13),
    ];
    for paint in &paints {
        let paint: Paint = serde_json::from_value(paint.clone()).unwrap();
        for matrix in matrices {
            for rect in rects {
                for sample in [None, Some(0usize), Some(3)] {
                    for origin in [[0, 0], [4, -3]] {
                        for image in [[64u32, 40], [7, 7], [1, 5]] {
                            let actual = image_sampling_grid_with_sketch_sampling(
                                rect,
                                matrix,
                                [120., 80.],
                                image,
                                &paint,
                                sample,
                                0,
                                origin,
                                false,
                                None,
                            );
                            let expected = reference_image_grid(
                                rect,
                                matrix,
                                [120., 80.],
                                image,
                                &paint,
                                sample,
                                origin,
                            );
                            match (actual, expected) {
                                (Ok(actual), Ok(expected)) => {
                                    assert_eq!(actual.len(), expected.len());
                                    for (i, (left, right)) in
                                        actual.iter().zip(expected).enumerate()
                                    {
                                        assert_eq!(
                                            left.to_bits(),
                                            right.to_bits(),
                                            "index {i} fit {} rect {rect:?} image {image:?}",
                                            paint.fit
                                        );
                                    }
                                }
                                (Err(left), Err(right)) => assert_eq!(
                                    left, right,
                                    "fit {} rect {rect:?} image {image:?}",
                                    paint.fit
                                ),
                                (left, right) => panic!(
                                    "grid status diverged fit {} rect {rect:?} image {image:?}: {left:?} vs {right:?}",
                                    paint.fit
                                ),
                            }
                        }
                    }
                }
            }
        }
    }
}

fn reference_image_grid(
    rect: Rect,
    matrix: Transform,
    size: [f64; 2],
    image: [u32; 2],
    paint: &Paint,
    sample: Option<usize>,
    origin: [i32; 2],
) -> Result<Vec<f32>, String> {
    let offset = match sample {
        Some(i) => *crate::fidelity::SAMPLE_OFFSETS
            .get(i)
            .ok_or("Invalid image sample index")?,
        None => (0.5, 0.5),
    };
    let coordinates = ImageCoordinates::new(paint, size, matrix, rect, image)?;
    let mut values =
        crate::sampling::coordinate_grid(rect, Rect::new(0, 0, image[0], image[1]), |x, y| {
            coordinates.at(Point::new(f64::from(x) + offset.0, f64::from(y) + offset.1))
        })?;
    if origin != [0, 0] {
        for value in values.chunks_exact_mut(4) {
            if value[0] != -2. {
                value[0] += origin[0] as f32;
                value[1] += origin[1] as f32;
            }
        }
    }
    Ok(values)
}

#[test]
fn prepared_linear_axes_match_original_point_chain_at_float_boundaries() {
    for fit in ["cover", "contain", "stretch"] {
        for inverse in [
            Transform::default(),
            Transform([
                0.0078125,
                1.9135106236677394e-18,
                -1.9135106236677394e-18,
                0.0078125,
                8.775390625,
                -0.21484375,
            ]),
            Transform([-0.75, 0.25, -0.125, 1.5, 10., -3.]),
            Transform([1e300, 0., -0., 1e-300, -0., 0.]),
        ] {
            for paint_inverse in [None, Some(Transform([0.7, -0., 0., -1.1, 0.2, 0.4]))] {
                for size in [[1920., 1080.], [31., 19.], [1e-300, 1e300]] {
                    for image in [[1920., 1080.], [1., 1.], [4_294_967_295., 7.]] {
                        let coordinates = ImageCoordinates {
                            inverse,
                            projection: None,
                            paint_inverse,
                            size,
                            image,
                            fit: fit.into(),
                            pattern: None,
                            sketch_integer_magnification: false,
                            sketch_motion_phase: None,
                            linear_placement: ImageCoordinates::place_linear_image(
                                paint_inverse,
                                fit,
                                size,
                                image,
                            ),
                        };
                        for x in [
                            -2_147_483_648.,
                            -0.5,
                            -0.,
                            0.,
                            f64::from_bits(0.5f64.to_bits() - 1),
                            0.5,
                            f64::from_bits(0.5f64.to_bits() + 1),
                            2_147_483_646.875,
                        ] {
                            for y in [-1281.875, -0., 0.125, 0.5, 3480.875] {
                                let point = coordinates.linear_point(Point::new(x, y));
                                for (axis, q) in [point.x, point.y].into_iter().enumerate() {
                                    let actual = ImageLinearAxis::new(&coordinates, axis)
                                        .sample(Point::new(x, y));
                                    if !q.is_finite() {
                                        assert!(actual.is_none());
                                        continue;
                                    }
                                    let value = q.clamp(0.5, image[axis] - 0.5) - 0.5;
                                    let cell = value.floor();
                                    let region = if fit != "contain" {
                                        0
                                    } else if q < 0. {
                                        -1
                                    } else if q >= image[axis] {
                                        1
                                    } else {
                                        0
                                    };
                                    let expected = ImageAxisSample {
                                        cell,
                                        fraction: (value - cell) as f32,
                                        region,
                                    };
                                    assert!(
                                        actual.expect("finite axis").same_bits(&expected),
                                        "axis={axis}, fit={fit}, x={x}, y={y}, size={size:?}, image={image:?}"
                                    );
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

fn png_uri(width: u32, height: u32) -> String {
    let mut buffer = Vec::new();
    image::DynamicImage::ImageRgba8(image::RgbaImage::from_fn(width, height, |x, y| {
        image::Rgba([(x % 256) as u8, (y % 256) as u8, 128, 255])
    }))
    .write_to(
        &mut std::io::Cursor::new(&mut buffer),
        image::ImageFormat::Png,
    )
    .unwrap();
    format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(buffer)
    )
}

#[test]
fn inline_sampler_keeps_the_admitted_base_and_selects_real_mips() {
    let uri = png_uri(8, 8);
    let mut images = Images::default();
    let base = images.image(&uri).unwrap();
    for (side, mips, level) in [(2, false, 0), (8, true, 0), (2, true, 2), (8, false, 0)] {
        images.set_mip_enabled(mips);
        let node: Node = serde_json::from_value(serde_json::json!({
            "id": "rect", "kind": "rectangle", "width": side, "height": side,
            "fills": [{"kind": "image", "fit": "stretch", "color": "#000000", "image": uri}]
        }))
        .unwrap();
        let sampler = Sampler::new(
            &node.fills[0],
            &node,
            Transform::default(),
            Rect::new(0, 0, side, side),
            &mut images,
        )
        .unwrap();
        let Some(SampleImage::Surface(chosen)) = sampler.image else {
            panic!("inline images must use a decoded surface");
        };
        if level == 0 {
            assert!(Arc::ptr_eq(&chosen, &base));
        } else {
            assert_eq!(images.resident_pixels(), 64 + 16 + 4);
            assert!(Arc::ptr_eq(&chosen, &images.image_at(&uri, level).unwrap()));
        }
    }
}

#[test]
fn decoded_cache_pressure_reclaims_only_unborrowed_images() {
    let mut images = Images::default();
    images.set_color_settings(Some(crate::color::ColorSettings::default()));
    for width in 2048..2053 {
        let image = images.image(&png_uri(width, 1024)).unwrap();
        assert_eq!(image.rect.w, width);
        assert!(images.resident_pixels() <= 8_388_608);
    }
    // The fourth image needs a real eviction; the previous implementation
    // refused it even though all earlier borrowers had already returned.
    assert!(images.cache.len() < 5);
}

#[test]
fn decoded_cache_pressure_preserves_borrowed_pixels_and_the_original_allowance() {
    let mut images = Images::default();
    images.set_color_settings(Some(crate::color::ColorSettings::default()));
    let held = images.image(&png_uri(2048, 1024)).unwrap();
    let before = held.pixels[0];
    drop(images.image(&png_uri(1024, 1024)).unwrap());
    let error = images.image(&png_uri(4096, 1792)).err().unwrap();
    assert!(error.contains("Decoded image budget exceeded"));
    assert_eq!(images.resident_pixels(), 2048 * 1024);
    assert_eq!(held.pixels[0], before);
    assert_eq!(images.cache.len(), 1);
    let weak = Arc::downgrade(&held);
    drop(held);
    assert!(images.image(&png_uri(4096, 1792)).is_err());
    assert!(weak.upgrade().is_some());
    assert_eq!(images.resident_pixels(), 2048 * 1024);
}

#[test]
fn oversized_assets_fail_explicitly_instead_of_replacing_source_pixels() {
    // Admission itself needs no huge fixture or decode allocation.
    for (settings, width, height, resident) in [
        (None, 5000, 4000, 0),
        (Some(crate::color::ColorSettings::default()), 4096, 4096, 0),
        (None, 2, 1, 16_777_215),
        (None, 1, 1, usize::MAX),
    ] {
        let error = admit_image_pixels(width, height, settings, resident).unwrap_err();
        assert!(error.contains("without loss"), "{error}");
    }
    assert!(admit_image_pixels(4096, 4096, None, 0).is_ok());
    assert!(
        admit_image_pixels(4096, 2048, Some(crate::color::ColorSettings::default()), 0).is_ok()
    );
}

#[test]
fn rejected_decode_does_not_consume_residency() {
    let uri = png_uri(2, 1);
    let mut images = Images::default();
    images.pixels = 16_777_215;
    assert!(
        images
            .image(&uri)
            .err()
            .expect("over-budget decode must fail")
            .contains("without loss")
    );
    assert_eq!(images.resident_pixels(), 16_777_215);
    assert!(images.cache.is_empty());
}

fn crc32(bytes: &[u8]) -> u32 {
    let mut value = !0u32;
    for byte in bytes {
        value ^= *byte as u32;
        for _ in 0..8 {
            value = if value & 1 == 1 {
                0xEDB8_8320 ^ (value >> 1)
            } else {
                value >> 1
            };
        }
    }
    !value
}

fn png_chunk(out: &mut Vec<u8>, kind: &[u8; 4], data: &[u8]) {
    out.extend((data.len() as u32).to_be_bytes());
    let start = out.len();
    out.extend(kind);
    out.extend(data);
    out.extend(crc32(&out[start..]).to_be_bytes());
}

/// 2×2 grey PNG whose deflate stream is stored rather than compressed, so
/// two grey levels encode to exactly the same number of bytes.
fn grey_uri(grey: u8) -> String {
    let raw = [0, grey, grey, 0, grey, grey];
    let (mut a, mut b) = (1u32, 0u32);
    for byte in raw {
        a = (a + byte as u32) % 65521;
        b = (b + a) % 65521;
    }
    let mut zlib = vec![0x78, 0x01, 0x01, 6, 0, 0xF9, 0xFF];
    zlib.extend(raw);
    zlib.extend(((b << 16) | a).to_be_bytes());
    let mut png = b"\x89PNG\r\n\x1a\n".to_vec();
    png_chunk(&mut png, b"IHDR", &[0, 0, 0, 2, 0, 0, 0, 2, 8, 0, 0, 0, 0]);
    png_chunk(&mut png, b"IDAT", &zlib);
    png_chunk(&mut png, b"IEND", &[]);
    format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(png)
    )
}

fn asset(uri: &str) -> Asset {
    Asset {
        uri: Arc::from(uri),
        image: CachedImage {
            base: Arc::new(decode(uri, None, false, 0).unwrap().0),
            chain: Vec::new(),
        },
    }
}

#[test]
fn an_address_reused_by_different_bytes_is_not_served_the_previous_asset() {
    let mut bytes = grey_uri(40).into_bytes();
    let mut images = Images::default();
    let first = images.image(std::str::from_utf8(&bytes).unwrap()).unwrap();
    let second = grey_uri(200);
    assert_eq!(bytes.len(), second.len());
    bytes.copy_from_slice(second.as_bytes());
    let reused = images.image(std::str::from_utf8(&bytes).unwrap()).unwrap();
    assert_eq!(
        reused.pixels,
        Images::default().image(&second).unwrap().pixels
    );
    assert_ne!(reused.pixels, first.pixels);
    assert_eq!(images.cache.len(), 2);
}

#[test]
fn a_remembered_address_whose_asset_was_reclaimed_decodes_again() {
    let uri = png_uri(4, 4);
    let mut images = Images::default();
    let pixels = images.image(&uri).unwrap().pixels.clone();
    images.reclaim_unborrowed().unwrap();
    assert!(images.cache.is_empty());
    assert_eq!(images.resident_pixels(), 0);
    assert_eq!(images.image(&uri).unwrap().pixels, pixels);
    assert_eq!(images.cache.len(), 1);
    assert_eq!(images.resident_pixels(), 16);
}

#[test]
fn a_decoded_asset_is_remembered_by_address() {
    let uri = png_uri(4, 4);
    let mut images = Images::default();
    assert!(images.remembered(&uri).is_none());
    images.image(&uri).unwrap();
    let hash = images.remembered(&uri).expect("decoded above");
    assert_eq!(hash, images.hash_of(&uri));
    // The same bytes at another address are hashed again, not assumed.
    let copy = uri.clone();
    assert!(images.remembered(&copy).is_none());
    assert!(images.image(&copy).is_ok());
    assert_eq!(images.cache.len(), 1);
    assert_eq!(images.remembered(&copy).expect("decoded above"), hash);
}

#[test]
fn assets_sharing_a_hash_stay_whole_uris_inside_one_bucket() {
    let (a, b, c) = (png_uri(2, 2), png_uri(3, 3), png_uri(4, 4));
    let mut bucket = Bucket::One(asset(&a));
    bucket.insert(asset(&b));
    assert_eq!(bucket.find_mut(&a).unwrap().uri.as_ref(), a);
    assert_eq!(bucket.find_mut(&b).unwrap().uri.as_ref(), b);
    assert!(bucket.find_mut(&c).is_none());
    bucket.insert(asset(&c));
    assert!(matches!(&bucket, Bucket::Many(assets) if assets.len() == 3));
    let mut images = Images::default();
    images.cache.insert(7, bucket);
    images.retain_assets(|asset| asset.uri.as_ref() != b);
    assert_eq!(images.cache.len(), 1);
    assert_eq!(images.asset(7, &a).unwrap().uri.as_ref(), a);
    assert_eq!(images.asset(7, &c).unwrap().uri.as_ref(), c);
    assert!(images.asset(7, &b).is_none());
    images.retain_assets(|_| false);
    assert!(images.cache.is_empty());
    images.cache.insert(9, Bucket::One(asset(&a)));
    images.retain_assets(|asset| asset.uri.as_ref() != a);
    assert!(images.cache.is_empty());
}

#[test]
fn within_budget_assets_keep_their_native_dimensions() {
    let uri = png_uri(100, 80);
    let mut images = Images::default();
    let surface = images.image(&uri).expect("decode succeeds");
    assert_eq!((surface.rect.w, surface.rect.h), (100, 80));
    assert_eq!(
        surface.pixels[37],
        Pixel::rgba(37. / 255., 0., 128. / 255., 1.)
    );
}

#[test]
fn managed_native_decode_preserves_adjacent_16_bit_samples() {
    let source = image::ImageBuffer::from_fn(2, 1, |x, _| {
        image::Rgba([32768u16 + x as u16, 16384, 8192, 65535])
    });
    let mut buffer = Vec::new();
    image::DynamicImage::ImageRgba16(source)
        .write_to(
            &mut std::io::Cursor::new(&mut buffer),
            image::ImageFormat::Png,
        )
        .unwrap();
    let uri = format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(buffer)
    );
    assert!(
        decode(&uri, None, false, 0)
            .err()
            .expect("SDR cannot silently discard source precision")
            .contains("color-managed")
    );
    let (surface, count) =
        decode(&uri, Some(crate::color::ColorSettings::default()), false, 0).unwrap();
    assert_eq!((surface.rect.w, surface.rect.h, count), (2, 1, 2));
    assert!(
        surface.pixels[1].0[0] > surface.pixels[0].0[0],
        "adjacent 16-bit samples must not collapse to RGBA8"
    );
    assert_eq!(surface.pixels[0].0[3], 1.);
    // An explicitly encoded-sRGB document retains its 16-bit source and
    // resolves it at the established unmanaged RGBA8 display boundary.
    let (surface, count) = decode(&uri, None, true, 0).unwrap();
    assert_eq!((surface.rect.w, surface.rect.h, count), (2, 1, 2));
    assert_eq!(surface.pixels[0].0[3], 1.);
    assert_ne!(
        surface.pixels[0].0[0], surface.pixels[1].0[0],
        "encoded-sRGB admission must keep adjacent 16-bit samples distinct"
    );
}

#[test]
fn encoded_srgb_decode_keeps_high_precision_non_png_sources_rejected() {
    let pixels16 = [32768u16, 16384, 8192, 65535, 32769, 16384, 8192, 65535];
    let tiff16 =
        image::ImageBuffer::<image::Rgba<u16>, _>::from_raw(2, 1, pixels16.to_vec()).unwrap();
    let mut bytes = Vec::new();
    image::DynamicImage::ImageRgba16(tiff16)
        .write_to(
            &mut std::io::Cursor::new(&mut bytes),
            image::ImageFormat::Tiff,
        )
        .unwrap();
    let uri = format!(
        "data:image/tiff;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&bytes)
    );
    assert!(
        decode(&uri, None, true, 0)
            .err()
            .expect("the encoded-sRGB exception is limited to PNG")
            .contains("color-managed")
    );

    let tiff32f = image::ImageBuffer::<image::Rgba<f32>, _>::from_raw(
        2,
        1,
        vec![2.0, 0.0, 0.0, 1.0, 2.0, 0.0, 0.0, 1.0],
    )
    .unwrap();
    let mut bytes = Vec::new();
    image::DynamicImage::ImageRgba32F(tiff32f)
        .write_to(
            &mut std::io::Cursor::new(&mut bytes),
            image::ImageFormat::Tiff,
        )
        .unwrap();
    let uri = format!(
        "data:image/tiff;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(&bytes)
    );
    assert!(
        decode(&uri, None, true, 0)
            .err()
            .expect("float samples still require color management")
            .contains("color-managed")
    );
}

#[test]
fn shared_gradient_matches_scalar_byte_sampling_at_half_codes() {
    let node: crate::scene::Node = serde_json::from_value(serde_json::json!({
        "id":"n", "kind":"rectangle", "width":24, "height":16,
        "fills":[{"kind":"radial","opacity":0.25,"color":"#2ccd29",
            "stops":[{"offset":0,"color":"#e08149"},{"offset":1,"color":"#428bd1"}]}]
    }))
    .unwrap();
    let mut images = Images::default();
    let sampler = Sampler::new(
        &node.fills[0],
        &node,
        Transform::default(),
        Rect::new(0, 0, 24, 16),
        &mut images,
    )
    .unwrap();
    let shared = sampler.shared_paint().unwrap();
    for x in 0..24 {
        for y in 0..16 {
            let point = Point::new(x as f64 + 0.375, y as f64 + 0.125);
            assert_eq!(bits(shared.at_rgba8(point)), bits(sampler.at_rgba8(point)));
        }
    }
    assert_eq!(shared.at_rgba8(Point::new(0., 0.)).0[0], 16. / 255.);
}

fn bits(pixel: Pixel) -> [u32; 4] {
    pixel.0.map(f32::to_bits)
}

fn linear_column_at_half_offset(width: usize) -> usize {
    (width - 1) / 2
}
fn radial_column_at_half_offset(width: usize) -> usize {
    width / 2 + width / 4
}
fn centre_row(height: usize) -> usize {
    (height - 1) / 2
}

#[test]
fn equal_offset_gradient_stops_select_later_stop_at_exact_boundary() {
    let render = |kind: &str, width: usize, height: usize, later: &str| {
        let document = serde_json::json!({
            "schemaVersion": 25,
            "id": "boundary-3881",
            "name": "boundary-3881",
            "pages": [{ "id": "p", "name": "p", "children": ["a"], "background": "#ffffff" }],
            "nodes": {
                "a": {
                    "id": "a", "kind": "rectangle", "width": width, "height": height,
                    "fills": [{
                        "kind": kind, "color": "#ffffff", "angle": 0.0,
                        "stops": [
                            { "offset": 0.0, "color": "#000000" },
                            { "offset": 0.5, "color": "#224488" },
                            { "offset": 0.5, "color": later },
                            { "offset": 1.0, "color": "#ffffff" }
                        ]
                    }]
                }
            }
        })
        .to_string();
        let mut engine = crate::Engine::new();
        engine.load_document(&document).unwrap();
        let options = serde_json::from_value(serde_json::json!({
            "pageId": "p", "width": width, "height": height,
            "view": { "x": 0.0, "y": 0.0, "zoom": 1.0 },
            "transparent": true, "grid": false, "rasterProfile": "analytic"
        }))
        .unwrap();
        engine.render(&options).unwrap()
    };
    let pixel = |rgba: &[u8], width: usize, x: usize, y: usize| {
        let i = (y * width + x) * 4;
        [rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3]]
    };
    let linear = render("linear", 21, 5, "#ee9911");
    assert_eq!(
        pixel(&linear, 21, linear_column_at_half_offset(21), centre_row(5)),
        [238, 153, 17, 255],
    );
    let radial = render("radial", 6, 5, "#ee9911");
    assert_eq!(
        pixel(&radial, 6, radial_column_at_half_offset(6), centre_row(5)),
        [238, 153, 17, 255],
    );
    let translucent = render(
        "linear",
        21,
        5,
        "color(srgb 0.9333333333333333 0.6 0.06666666666666667 / 0.5)",
    );
    assert_eq!(
        pixel(
            &translucent,
            21,
            linear_column_at_half_offset(21),
            centre_row(5)
        ),
        [238, 153, 17, 128],
    );
}

fn plain_matches_at(fit: &str, zoom: f64, tx: f64, ty: f64, opacity: f32, offset: (f64, f64)) {
    let uri = png_uri(12, 9);
    let node: crate::scene::Node = serde_json::from_value(serde_json::json!({
        "id": "n", "kind": "rectangle", "width": 20.0, "height": 14.0,
        "fills": [{ "kind": "image", "color": "#000000", "image": uri, "fit": fit, "opacity": opacity }]
    })).unwrap();
    let paint = node.fills[0].clone();
    let mut images = Images::default();
    let matrix = Transform([zoom, 0., 0., zoom, tx, ty]);
    let rect = Rect::new(-3, -2, 28, 20);
    let mut sampler = Sampler::new(&paint, &node, matrix, rect, &mut images).unwrap();
    sampler.prepare_sampled(&paint, rect, true).unwrap();
    let plain = sampler.plain_linear_image().expect("separable bitmap");
    for y in -4..24 {
        for x in -4..30 {
            let point = Point::new(x as f64 + offset.0, y as f64 + offset.1);
            assert_eq!(
                bits(sampler.at(point)),
                bits(plain.color(point.x, point.y)),
                "{fit} zoom={zoom} at {point:?}"
            );
        }
    }
}

#[test]
fn separable_bitmap_shading_matches_the_analytic_sampler() {
    for fit in ["stretch", "cover", "contain"] {
        for zoom in [0.5, 1.0, 2.0] {
            for (tx, ty) in [(0., 0.), (3.25, -1.5), (-4., 2.75)] {
                for opacity in [1.0, 0.35] {
                    for offset in [
                        (0.5, 0.5),
                        (0.375, 0.125),
                        (0.875, 0.375),
                        (0.125, 0.625),
                        (0.625, 0.875),
                    ] {
                        plain_matches_at(fit, zoom, tx, ty, opacity, offset);
                    }
                }
            }
        }
    }
    let uri = png_uri(16, 16);
    let node: crate::scene::Node = serde_json::from_value(serde_json::json!({
        "id": "n", "kind": "rectangle", "width": 8.0, "height": 8.0,
        "fills": [{ "kind": "image", "color": "#000000", "image": uri, "fit": "stretch" }]
    }))
    .unwrap();
    let paint = &node.fills[0];
    let mut images = Images::default();
    let matrix = Transform([1., 0., 0., 1., 0., 0.]);
    let mut sampler =
        Sampler::new(paint, &node, matrix, Rect::new(0, 0, 8, 8), &mut images).unwrap();
    sampler
        .prepare_sampled(paint, Rect::new(0, 0, 8, 8), true)
        .unwrap();
    assert!(
        sampler.plain_linear_image().is_none(),
        "2× minification stays on the footprint filter"
    );
    let rotated = Transform([0.6, 0.8, -0.8, 0.6, 1., 2.]);
    let mut sampler =
        Sampler::new(paint, &node, rotated, Rect::new(0, 0, 8, 8), &mut images).unwrap();
    sampler
        .prepare_sampled(paint, Rect::new(0, 0, 8, 8), true)
        .unwrap();
    assert!(
        sampler.plain_linear_image().is_none(),
        "rotated bitmaps keep the general sampler"
    );
}

#[test]
fn reused_bitmap_plane_matches_a_fresh_engine_for_pan_and_zoom() {
    let uri = png_uri(48, 36);
    let document = serde_json::json!({
        "schemaVersion": 5, "id": "bitmap", "name": "bitmap",
        "pages": [{ "id": "p", "name": "p", "children": ["a"], "background": "#ffffff" }],
        "nodes": { "a": {
            "id": "a", "kind": "rectangle", "width": 96.0, "height": 72.0,
            "fills": [{ "kind": "image", "color": "#000000", "image": uri, "fit": "cover", "opacity": 1 }]
        } }
    }).to_string();
    let views = [
        (0., 0., 1.),
        (-0.25, -0.125, 1.),
        (-1., 0., 1.),
        (-1.5, -0.5, 0.5),
        (-2.125, 0.375, 2.),
    ];
    let render = |engine: &mut crate::Engine, view: (f64, f64, f64)| {
        let options = serde_json::from_value(serde_json::json!({
            "pageId": "p", "width": 96, "height": 72,
            "view": { "x": view.0, "y": view.1, "zoom": view.2 },
            "transparent": false, "grid": false, "rasterProfile": "analytic"
        }))
        .unwrap();
        engine.render_unretained(&options).unwrap()
    };
    let mut warm = crate::Engine::new();
    warm.load_document(&document).unwrap();
    let mut frames = Vec::new();
    for view in views {
        frames.push(render(&mut warm, view));
    }
    for (view, warm_frame) in views.into_iter().zip(frames) {
        let mut fresh = crate::Engine::new();
        fresh.load_document(&document).unwrap();
        assert_eq!(render(&mut fresh, view), warm_frame, "view {view:?}");
    }
}

#[test]
fn issue_2637_diamond_gradient_uses_l1_diamond_metric() {
    let document = serde_json::json!({
        "schemaVersion": 25,
        "id": "diamond-2637",
        "name": "diamond-2637",
        "pages": [{ "id": "p", "name": "p", "children": ["a"], "background": "#ffffff" }],
        "nodes": {
            "a": {
                "id": "a",
                "kind": "rectangle",
                "width": 100.0,
                "height": 100.0,
                "fills": [{
                    "kind": "diamond",
                    "color": "#ff0000",
                    "opacity": 1.0,
                    "angle": 0.0,
                    "stops": [
                        { "offset": 0.0, "color": "#ff0000" },
                        { "offset": 1.0, "color": "#0000ff" }
                    ]
                }]
            }
        }
    })
    .to_string();
    let mut engine = crate::Engine::new();
    engine.load_document(&document).unwrap();
    let opts = serde_json::from_value(serde_json::json!({
        "pageId": "p",
        "width": 100,
        "height": 100,
        "view": { "x": 0.0, "y": 0.0, "zoom": 1.0 },
        "transparent": false,
        "grid": false,
        "rasterProfile": "analytic"
    }))
    .unwrap();
    let rgba = engine.render(&opts).unwrap();
    let px = |x: usize, y: usize| {
        let i = (y * 100 + x) * 4;
        [rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3]]
    };
    // Center (50, 50): t ≈ 0 -> red.
    let center = px(50, 50);
    assert!(center[0] > 240 && center[2] < 15, "center={center:?}");
    // Cardinal midpoint (75, 50) samples pixel center (75.5, 50.5):
    // L1 = 2*(|0.755-0.5| + |0.505-0.5|) = 0.52 -> R≈122, B≈133.
    let cardinal = px(75, 50);
    assert!(
        (cardinal[0] as i32 - 122).abs() <= 4 && (cardinal[2] as i32 - 133).abs() <= 4,
        "cardinal midpoint should match L1=0.52 (R~122, B~133), got {cardinal:?}"
    );
    // Diagonal (75, 75): L1 = 2*(0.25 + 0.25) = 1.0 -> pure blue (whereas L∞ square gave 0.5!).
    let diagonal = px(75, 75);
    assert!(
        diagonal[0] <= 5 && diagonal[2] >= 250,
        "diagonal (75,75) must reach end stop under L1 diamond metric, got {diagonal:?}"
    );
}

#[test]
fn coincident_inner_gradient_stops_choose_later_stop_exactly_3881() {
    fn render(width: u32, height: u32, paint: serde_json::Value) -> Vec<u8> {
        let document = serde_json::json!({
            "schemaVersion": 25,
            "id": "coincident-3881",
            "name": "coincident-3881",
            "pages": [{
                "id": "p", "name": "p", "children": ["r"], "background": "#ffffff"
            }],
            "nodes": {
                "r": {
                    "id": "r", "kind": "rectangle",
                    "width": width, "height": height,
                    "fills": [paint]
                }
            }
        })
        .to_string();
        let mut engine = crate::Engine::new();
        engine.load_document(&document).unwrap();
        let opts = serde_json::from_value(serde_json::json!({
            "pageId": "p",
            "width": width,
            "height": height,
            "view": { "x": 0.0, "y": 0.0, "zoom": 1.0 },
            "transparent": true,
            "grid": false,
            "rasterProfile": "analytic"
        }))
        .unwrap();
        engine.render(&opts).unwrap()
    }
    fn pixel(rgba: &[u8], width: usize, x: usize, y: usize) -> [u8; 4] {
        let i = (y * width + x) * 4;
        [rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3]]
    }
    let stops = |second: &str| {
        serde_json::json!([
            {"offset": 0, "color": "#224488"},
            {"offset": 0.5, "color": "#224488"},
            {"offset": 0.5, "color": second},
            {"offset": 1, "color": second}
        ])
    };

    let linear = render(
        21,
        8,
        serde_json::json!({
            "kind": "linear", "color": "#000000", "angle": 0.0,
            "stops": stops("#ee9911")
        }),
    );
    assert_eq!(
        pixel(&linear, 21, linear_column_at_half_offset(21), 4),
        [238, 153, 17, 255]
    );
    assert_eq!(pixel(&linear, 21, 4, 4), [34, 68, 136, 255]);
    assert_eq!(pixel(&linear, 21, 16, 4), [238, 153, 17, 255]);

    let radial = render(
        10,
        7,
        serde_json::json!({
            "kind": "radial", "color": "#000000", "angle": 0.0,
            "stops": stops("#ee9911")
        }),
    );
    assert_eq!(
        pixel(&radial, 10, radial_column_at_half_offset(10), centre_row(7)),
        [238, 153, 17, 255],
    );
    assert_eq!(pixel(&radial, 10, 4, 3), [34, 68, 136, 255]);
    assert_eq!(pixel(&radial, 10, 8, 3), [238, 153, 17, 255]);

    let alpha = render(
        21,
        8,
        serde_json::json!({
            "kind": "linear", "color": "#000000", "angle": 0.0,
            "stops": stops("color(srgb 0.9333333333333333 0.6 0.06666666666666667 / 0.5)")
        }),
    );
    assert_eq!(
        pixel(&alpha, 21, linear_column_at_half_offset(21), 4),
        [238, 153, 17, 128]
    );
    assert_eq!(pixel(&alpha, 21, 4, 4), [34, 68, 136, 255]);
    assert_eq!(pixel(&alpha, 21, 16, 4), [238, 153, 17, 128]);
}

#[test]
fn issue_2637_figma_drop_shadow_spread_preserves_rounded_circle_corners() {
    let document = serde_json::json!({
        "schemaVersion": 25,
        "id": "shadow-spread-2637",
        "name": "shadow-spread-2637",
        "pages": [{ "id": "p", "name": "p", "children": ["circle"], "background": "#ffffff" }],
        "nodes": {
            "circle": {
                "id": "circle",
                "kind": "ellipse",
                "width": 100.0,
                "height": 100.0,
                "transform": [1.0, 0.0, 0.0, 1.0, 50.0, 50.0],
                "fills": [{ "kind": "solid", "color": "#4477dd", "opacity": 1.0 }],
                "effects": [{
                    "kind": "shadow",
                    "visible": true,
                    "x": 0.0,
                    "y": 0.0,
                    "radius": 0.0,
                    "spread": 24.0,
                    "color": "#000000",
                    "opacity": 1.0,
                    "showShadowBehindNode": false
                }]
            }
        }
    })
    .to_string();
    let mut engine = crate::Engine::new();
    engine.load_document(&document).unwrap();
    let opts = serde_json::from_value(serde_json::json!({
        "pageId": "p",
        "width": 200,
        "height": 200,
        "view": { "x": 0.0, "y": 0.0, "zoom": 1.0 },
        "transparent": false,
        "grid": false,
        "rasterProfile": "analytic"
    }))
    .unwrap();
    let rgba = engine.render(&opts).unwrap();
    let px = |x: usize, y: usize| {
        let i = (y * 200 + x) * 4;
        [rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3]]
    };
    // Circle center is (100, 100), radius = 50, spread = 24 -> true shadow radius = 74.
    // Cardinal (168, 100) has distance 68 < 74 -> black shadow.
    assert_eq!(
        px(168, 100),
        [0, 0, 0, 255],
        "cardinal inside spread radius"
    );
    // Diagonal (156, 156) has distance sqrt(56^2 + 56^2) ≈ 79.2 > 74 -> pure white!
    // (Square L∞ dilation put shadow all the way out to (174, 174), painting (156, 156) black.)
    assert_eq!(
        px(156, 156),
        [255, 255, 255, 255],
        "diagonal outside circular spread radius must stay pure white"
    );
}
