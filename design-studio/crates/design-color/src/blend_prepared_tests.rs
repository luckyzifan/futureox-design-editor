use super::*;

#[test]
fn plus_darker_keeps_its_name_and_matches_linear_burn() {
    assert!(valid_mode("plus-darker"));
    assert_eq!(BlendMode::from_name("plus-darker"), BlendMode::PlusDarker);
    let dst = Pixel([0.25, 0.5, 0.75, 1.0]);
    let src = Pixel([0.5, 0.5, 0.25, 1.0]);
    let darker = over(dst, src, "plus-darker");
    let burn = over(dst, src, "linear-burn");
    assert_eq!(darker.0.map(f32::to_bits), burn.0.map(f32::to_bits));
}
fn legacy_channel(b: f32, s: f32, mode: &str) -> f32 {
    match mode {
        "multiply" => b * s,
        "screen" => b + s - b * s,
        "overlay" => {
            if b <= 0.5 {
                2. * b * s
            } else {
                1. - 2. * (1. - b) * (1. - s)
            }
        }
        "darken" => b.min(s),
        "lighten" => b.max(s),
        "color-dodge" => {
            if b <= 0. {
                0.
            } else if s >= 1. {
                1.
            } else {
                (b / (1. - s)).min(1.)
            }
        }
        "color-burn" => {
            if b >= 1. {
                1.
            } else if s <= 0. {
                0.
            } else {
                1. - ((1. - b) / s).min(1.)
            }
        }
        "hard-light" => {
            if s <= 0.5 {
                2. * b * s
            } else {
                1. - 2. * (1. - b) * (1. - s)
            }
        }
        "soft-light" => {
            if s <= 0.5 {
                b - (1. - 2. * s) * b * (1. - b)
            } else {
                let d = if b <= 0.25 {
                    ((16. * b - 12.) * b + 4.) * b
                } else {
                    b.sqrt()
                };
                b + (2. * s - 1.) * (d - b)
            }
        }
        "difference" => (b - s).abs(),
        "exclusion" => b + s - 2. * b * s,
        _ => s,
    }
}
// W3C Compositing and Blending Level 1, source-over with premultiplied storage.
// https://www.w3.org/TR/compositing-1/#blending
fn legacy_over(dst: Pixel, src: Pixel, mode: &str) -> Pixel {
    if src.0[3] <= 0. {
        return dst;
    }
    if dst.0[3] <= 0. {
        return src;
    }
    if mode == "normal" {
        let inverse = 1. - src.0[3];
        return Pixel(std::array::from_fn(|i| src.0[i] + dst.0[i] * inverse));
    }
    let b = dst.rgb();
    let s = src.rgb();
    let mixed = match mode {
        "hue" => set_lum(set_sat(s, sat(b)), lum(b)),
        "saturation" => set_lum(set_sat(b, sat(s)), lum(b)),
        "color" => set_lum(s, lum(b)),
        "luminosity" => set_lum(b, lum(s)),
        // Figma blend types 17/18:
        // linear-burn = max(0, backdrop + source - 1) per channel in
        // premultiplied space; linear-dodge = min(1, backdrop + source).
        "linear-burn" => [
            (b[0] + s[0] - 1.).max(0.),
            (b[1] + s[1] - 1.).max(0.),
            (b[2] + s[2] - 1.).max(0.),
        ],
        "linear-dodge" => [
            (b[0] + s[0]).min(1.),
            (b[1] + s[1]).min(1.),
            (b[2] + s[2]).min(1.),
        ],
        _ => [
            legacy_channel(b[0], s[0], mode),
            legacy_channel(b[1], s[1], mode),
            legacy_channel(b[2], s[2], mode),
        ],
    };
    let sa = src.0[3];
    let da = dst.0[3];
    Pixel([
        src.0[0] * (1. - da) + sa * da * mixed[0] + dst.0[0] * (1. - sa),
        src.0[1] * (1. - da) + sa * da * mixed[1] + dst.0[1] * (1. - sa),
        src.0[2] * (1. - da) + sa * da * mixed[2] + dst.0[2] * (1. - sa),
        sa + da * (1. - sa),
    ])
}

#[test]
fn parsed_modes_preserve_all_original_float_words() {
    let modes=["normal","multiply","screen","overlay","darken","lighten","color-dodge","color-burn","hard-light","soft-light","difference","exclusion","hue","saturation","color","luminosity","linear-burn","linear-dodge","unknown"];
    let mut seed=7_u32;
    for mode in modes {
        let parsed=BlendMode::from_name(mode);
        for _ in 0..3000 {
            let mut value=||{seed=seed.wrapping_mul(1664525).wrapping_add(1013904223);(seed>>8) as f32/(1_u32<<24) as f32};
            // Verify SDR [0, 1] inputs keep exact bit-for-bit W3C float parity.
            let a=Pixel::rgba(value(),value(),value(),value());let b=Pixel::rgba(value(),value(),value(),value());
            assert_eq!(over_mode(a,b,parsed).0.map(f32::to_bits),legacy_over(a,b,mode).0.map(f32::to_bits));
            assert_eq!(over_mode(a,Pixel::default(),parsed).0.map(f32::to_bits),legacy_over(a,Pixel::default(),mode).0.map(f32::to_bits));
        }
    }
}

#[test]
fn extended_linear_hdr_and_display_p3_blends_preserve_hue_gamut_and_highlights() {
    // Issue #2685: HDR self-blend with `color` must not invert red to cyan.
    let hdr_red = Pixel::rgba(3.0, 1.5, 1.5, 1.0);
    let self_color = over(hdr_red, hdr_red, "color");
    assert!((self_color.0[0] - 3.0).abs() < 1e-5 && (self_color.0[1] - 1.5).abs() < 1e-5 && (self_color.0[2] - 1.5).abs() < 1e-5, "{self_color:?}");

    // Display P3 primary red in extended srgb-linear must not crush back to sRGB on `color` self-blend.
    let p3_red = Pixel::rgba(1.2249402, -0.042057, -0.0196376, 1.0);
    let p3_self = over(p3_red, p3_red, "color");
    for i in 0..3 {
        assert!((p3_self.0[i] - p3_red.0[i]).abs() < 1e-5, "channel {i}: {p3_self:?}");
    }

    // SoftLight must not blow up negative Display P3 channels via the [0, 0.25] cubic polynomial.
    let p3_green = Pixel::rgba(-0.22897, 1.0173, -0.0729, 1.0);
    let white = Pixel::rgba(1.0, 1.0, 1.0, 1.0);
    let soft = over(p3_green, white, "soft-light");
    assert!(soft.0[0] > -0.3 && soft.0[2] > -0.1, "SoftLight blew up negative P3 channels: {soft:?}");
    assert!((soft.0[0] - p3_green.0[0]).abs() < 1e-5, "{soft:?}");

    // Additive and dodge blends must not hard-clamp HDR > 1.0 when combined with black.
    let hdr = Pixel::rgba(2.0, 0.5, 0.5, 1.0);
    let black = Pixel::rgba(0.0, 0.0, 0.0, 1.0);
    for mode in ["plus-lighter", "linear-dodge", "color-dodge"] {
        let out = over(hdr, black, mode);
        assert!((out.0[0] - 2.0).abs() < 1e-5 && (out.0[1] - 0.5).abs() < 1e-5 && (out.0[2] - 0.5).abs() < 1e-5, "{mode}: {out:?}");
    }
}
#[test]
fn row_composite_keeps_clip_bounds_mask_order_and_exact_pixels() {
    for mode in ["normal","multiply","hue","linear-burn","unknown"] {
        let mut target=Surface::new(Rect::new(-9,-3,27,21)).unwrap();
        let mut source=Surface::new(Rect::new(-2,-8,13,19)).unwrap();
        for (i,p) in target.pixels.iter_mut().enumerate(){*p=Pixel::rgba(0.2,0.3,0.7,(i%7) as f32/7.)}
        for (i,p) in source.pixels.iter_mut().enumerate(){*p=Pixel::rgba(0.8,0.4,0.1,(i%5) as f32/5.)}
        let mut expected=target.try_clone().unwrap();let r=target.rect.intersect(source.rect);let calls=std::cell::RefCell::new(Vec::new());
        for y in r.y..r.bottom(){for x in r.x..r.right(){let i=expected.rect.index(x,y).unwrap();let mask=(x+y).rem_euclid(5) as f32/5.;let opacity=0.73*mask;expected.pixels[i]=legacy_over(expected.pixels[i],source.at(x,y).opacity(opacity),mode);}}
        target.composite(&source,mode,0.73,|x,y|{calls.borrow_mut().push((x,y));(x+y).rem_euclid(5) as f32/5.});
        assert_eq!(*calls.borrow(),(r.y..r.bottom()).flat_map(|y|(r.x..r.right()).map(move|x|(x,y))).collect::<Vec<_>>());
        assert_eq!(target.pixels.iter().map(|p|p.0.map(f32::to_bits)).collect::<Vec<_>>(),expected.pixels.iter().map(|p|p.0.map(f32::to_bits)).collect::<Vec<_>>());
        let empty=Surface::new(Rect::new(100,100,1,1)).unwrap();target.composite(&empty,mode,1.,|_,_|panic!("empty clip"));
    }
}

#[test]
fn byte_composite_and_interpolation_rows_keep_exact_offset_arithmetic() {
    for byte in [false,true] {
        let mut target=Surface::new(Rect::new(-3,5,19,17)).unwrap();let mut source=Surface::new(Rect::new(0,0,15,19)).unwrap();
        for (i,p) in target.pixels.iter_mut().enumerate(){*p=Pixel::rgba(0.2,0.4,0.7,(i%11) as f32/11.).rgba8_quantized()}
        for (i,p) in source.pixels.iter_mut().enumerate(){*p=Pixel::rgba(0.6,0.3,0.1,(i%7) as f32/7.).rgba8_quantized()}
        let base=target.try_clone().unwrap();let mut expected=target.try_clone().unwrap();let r=target.rect.intersect(source.rect);
        let factor=|x:i32,y:i32|(x*3+y).rem_euclid(9) as f32/9.;
        for y in r.y..r.bottom(){for x in r.x..r.right(){let i=expected.rect.index(x,y).unwrap();expected.pixels[i]=expected.pixels[i].interpolate(source.at(x,y),factor(x,y),byte);}}
        target.interpolate(&source,factor,byte);
        assert_eq!(target.pixels.iter().map(|p|p.0.map(f32::to_bits)).collect::<Vec<_>>(),expected.pixels.iter().map(|p|p.0.map(f32::to_bits)).collect::<Vec<_>>());
        target=base.try_clone().unwrap();expected=base;
        for y in r.y..r.bottom(){for x in r.x..r.right(){let i=expected.rect.index(x,y).unwrap();expected.pixels[i]=expected.pixels[i].over_rgba8(source.at(x,y),0.63*factor(x,y));}}
        target.composite_rgba8(&source,0.63,factor);
        assert_eq!(target.pixels.iter().map(|p|p.0.map(f32::to_bits)).collect::<Vec<_>>(),expected.pixels.iter().map(|p|p.0.map(f32::to_bits)).collect::<Vec<_>>());
    }
}

#[test]
fn finite_bilinear_helper_matches_per_channel_reference_bit_for_bit() {
    fn next(state: &mut u32) -> u32 {
        *state ^= *state << 13;
        *state ^= *state >> 17;
        *state ^= *state << 5;
        *state
    }
    fn unit(state: &mut u32) -> f32 {
        (next(state) >> 8) as f32 / 16_777_216.0
    }
    fn channel(state: &mut u32) -> f32 {
        unit(state) * 4.0 - 1.5
    }
    let specials = [
        0.0f32,
        -0.0,
        1.0,
        -0.25,
        1e-12,
        f32::MIN_POSITIVE,
        -f32::MIN_POSITIVE,
        0.999_999_94,
        f32::NAN,
        f32::INFINITY,
        f32::NEG_INFINITY,
    ];
    let fractions = [
        0.0f32,
        1.0,
        0.25,
        0.5,
        0.999_999_94,
        -0.0,
        -1e-20,
        1.000_000_1,
        f32::NAN,
    ];
    let mut state = 0x9E37_79B9u32;
    for index in 0..4096usize {
        let corners = std::array::from_fn(|c| {
            if index % 7 == 0 {
                Pixel([0; 4].map(|_| specials[next(&mut state) as usize % specials.len()]))
            } else {
                let _ = c;
                Pixel([0; 4].map(|_| channel(&mut state)))
            }
        });
        let (u, v) = if index % 5 == 0 {
            (
                fractions[next(&mut state) as usize % fractions.len()],
                fractions[next(&mut state) as usize % fractions.len()],
            )
        } else {
            (unit(&mut state), unit(&mut state))
        };
        let expected = Pixel(std::array::from_fn(|channel| {
            crate::sampling::bilinear_finite(
                corners.map(|pixel| pixel.0[channel]),
                u,
                v,
            )
        }));
        let actual = super::sample_bilinear_finite_texels(corners, u, v);
        assert_eq!(actual.0.map(f32::to_bits), expected.0.map(f32::to_bits));
    }
    // Corner and constant-color fast paths retain exact sign/zero bits.
    let constant = [Pixel([-0.0, 0.0, 1.0, -0.5]); 4];
    for (u, v) in [(0.0, 0.0), (1.0, 0.0), (0.0, 1.0), (1.0, 1.0), (0.5, 0.5)] {
        let expected = Pixel(std::array::from_fn(|channel| {
            crate::sampling::bilinear_finite(constant.map(|pixel| pixel.0[channel]), u, v)
        }));
        let actual = super::sample_bilinear_finite_texels(constant, u, v);
        assert_eq!(actual.0.map(f32::to_bits), expected.0.map(f32::to_bits));
    }
}
