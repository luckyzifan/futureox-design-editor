//! Host-side proof for the slide-blur shader's exact box-mean division and
//! source-shape checks that keep the WGSL helper on every box-mean path.

const SLIDE_BLUR: &str = include_str!("../../design-gpu-packet/shaders/slide-blur.wgsl");

/// Mirrors one channel of `exact_box_mean` in `slide-blur.wgsl`.
fn exact_box_mean_host(sum: u32, denom: u32, inv: f32) -> u32 {
    let n = sum + denom / 2;
    let mut q = (n as f32 * inv) as u32;
    if q > 0 && q * denom > n {
        q -= 1;
    }
    if (q + 1) * denom <= n {
        q += 1;
    }
    q
}

/// The uncorrected f32 estimate used by the shader before its repairs.
fn reciprocal_estimate_host(sum: u32, denom: u32, inv: f32) -> u32 {
    ((sum + denom / 2) as f32 * inv) as u32
}

#[test]
fn sliding_box_shader_parses() {
    naga::front::wgsl::parse_str(SLIDE_BLUR).expect("slide-blur.wgsl");
}

#[test]
fn exact_box_mean_host_reciprocal_correction_is_exact_for_all_odd_denominators() {
    let mut checked = 0_u64;
    let mut corrected = 0_u64;
    for denom in (1_u32..=1025).step_by(2) {
        let inv = 1.0_f32 / denom as f32;
        for sum in 0..=255 * denom {
            let expected = (sum + denom / 2) / denom;
            let actual = exact_box_mean_host(sum, denom, inv);
            assert_eq!(actual, expected, "sum={sum} denom={denom}");
            if reciprocal_estimate_host(sum, denom, inv) != expected {
                corrected += 1;
            }
            checked += 1;
        }
    }
    // sum over odd d in [1, 1025] of (255 * d + 1)
    assert_eq!(checked, 67_108_608);
    // The f32 estimate is not always the floor; the integer repairs fire.
    assert_eq!(corrected, 6_773);
}

#[test]
fn exact_box_mean_host_covers_denominator_and_reciprocal_boundaries() {
    // d = 1: the reciprocal is exactly 1 and the quotient is the byte itself.
    for sum in 0..=255 {
        assert_eq!(exact_box_mean_host(sum, 1, 1.0), sum);
        assert_eq!(reciprocal_estimate_host(sum, 1, 1.0), sum);
    }

    // d = 1025 is the largest odd window (radius 512 in the unrestricted
    // slideBox path); n = sum + d / 2 stays below 2^24.
    let inv_1025 = 1.0_f32 / 1025.0;
    assert_eq!(255_u32 * 1025 + 1025 / 2, 261_887);
    assert!(261_887 < (1 << 24));
    assert_eq!(261_887_f32 as u32, 261_887);
    for (sum, expected) in [(0, 0), (512, 0), (513, 1), (261_375, 255)] {
        assert_eq!(
            exact_box_mean_host(sum, 1025, inv_1025),
            expected,
            "sum={sum}"
        );
    }

    // d = 41, sum = 21 (n = 41): the truncated reciprocal estimate is zero
    // although the true quotient is one, so only the +1 repair is needed.
    let inv_41 = 1.0_f32 / 41.0;
    assert_eq!(reciprocal_estimate_host(21, 41, inv_41), 0);
    assert_eq!(exact_box_mean_host(21, 41, inv_41), 1);
    assert_eq!(exact_box_mean_host(0, 41, inv_41), 0);
    assert_eq!(reciprocal_estimate_host(0, 41, inv_41), 0);

    // Every odd denominator has an exact result at n = d, including
    // denominators whose estimate is zero at that boundary.
    let mut zero_estimates_for_one = 0_u32;
    for denom in (1_u32..=1025).step_by(2) {
        let inv = 1.0_f32 / denom as f32;
        let sum = denom / 2 + 1;
        assert_eq!(exact_box_mean_host(sum, denom, inv), 1, "denom={denom}");
        if reciprocal_estimate_host(sum, denom, inv) == 0 {
            zero_estimates_for_one += 1;
        }
    }
    assert!(zero_estimates_for_one > 0);
}

fn wgsl_function_body<'a>(source: &'a str, marker: &str) -> &'a str {
    let start = source
        .find(marker)
        .unwrap_or_else(|| panic!("missing {marker}"));
    let open = start + source[start..].find('{').expect("function body");
    let mut depth = 0_usize;
    for (offset, byte) in source.as_bytes()[open..].iter().enumerate() {
        match byte {
            b'{' => depth += 1,
            b'}' => {
                depth -= 1;
                if depth == 0 {
                    return &source[start..=open + offset];
                }
            }
            _ => {}
        }
    }
    panic!("unterminated {marker}");
}

#[test]
fn slide_blur_routes_all_box_means_through_the_exact_reciprocal_helper() {
    assert!(
        SLIDE_BLUR.contains("fn exact_box_mean(sum: vec4<u32>, denom: u32, inv: f32) -> vec4<u32>")
    );
    assert!(!SLIDE_BLUR.contains("denom_vec"));
    assert!(!SLIDE_BLUR.contains("/ denom"));
    assert!(!SLIDE_BLUR.contains("window / 2u"));
    assert!(!SLIDE_BLUR.contains("/ vec4<u32>(window)"));

    let helper = wgsl_function_body(SLIDE_BLUR, "fn exact_box_mean(");
    assert!(helper.contains("vec4<f32>(n) * vec4<f32>(inv)"));
    assert!(helper.contains("q > vec4<u32>(0u)"));
    assert!(helper.contains("q * denom_v > n"));
    assert!(helper.contains("(q + vec4<u32>(1u)) * denom_v <= n"));

    let slide = wgsl_function_body(SLIDE_BLUR, "fn slideBox(");
    assert!(slide.contains("let inv = 1.0 / f32(denom);"));
    assert!(slide.contains("exact_box_mean(sum, denom, inv)"));

    let store = wgsl_function_body(SLIDE_BLUR, "fn store_tile_mean(");
    assert!(store.contains("let mean = exact_box_mean(rgba, window, inv);"));

    for marker in ["fn slideBoxTiled(", "fn slideBoxTiledBlocks("] {
        let body = wgsl_function_body(SLIDE_BLUR, marker);
        assert!(body.contains("let inv = 1.0 / f32(window);"), "{marker}");
        assert!(
            body.contains("store_tile_mean(vec2<u32>(gx, gy), sum, window, inv)"),
            "{marker}"
        );
    }
}
