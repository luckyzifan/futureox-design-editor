//! Host-side proof for the slide-blur shader's exact box-mean division and
//! source-shape checks that keep the WGSL helper on every box-mean path.

const SLIDE_BLUR: &str = include_str!("../../design-gpu-packet/shaders/slide-blur.wgsl");

fn exact_box_mean_host(sum: u32, denom: u32, inv: f32) -> u32 {
    if denom > 1025 {
        return (sum + denom / 2) / denom;
    }
    (sum as f32 * inv).round_ties_even() as u32
}

#[test]
fn sliding_box_shader_parses() {
    naga::front::wgsl::parse_str(SLIDE_BLUR).expect("slide-blur.wgsl");
}

#[test]
fn exact_box_mean_matches_all_byte_sums_even_with_reciprocal_error() {
    // WGSL permits 2.5 ULP for division. Bracket the correctly rounded
    // reciprocal by three representable steps in either direction. The
    // product and nearest-integer rounding are monotonic on this domain.
    for d in (1_u32..=1025).step_by(2) {
        let inv = 1.0 / d as f32;
        for bits in [inv.to_bits() - 3, inv.to_bits(), inv.to_bits() + 3] {
            let reciprocal = f32::from_bits(bits);
            for sum in 0..=255 * d {
                assert_eq!(
                    exact_box_mean_host(sum, d, reciprocal),
                    (sum + d / 2) / d,
                    "window={d} sum={sum} reciprocal={reciprocal}"
                );
            }
        }
    }
    // Confirm that a future wider box cannot accidentally take this shortcut.
    for sum in 0..=255 * 1027 {
        assert_eq!(exact_box_mean_host(sum, 1027, 0.0), (sum + 513) / 1027);
    }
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
    assert!(!SLIDE_BLUR.contains("window / 2u"));
    assert!(!SLIDE_BLUR.contains("/ vec4<u32>(window)"));

    let helper = wgsl_function_body(SLIDE_BLUR, "fn exact_box_mean(");
    assert!(helper.contains("round(vec4<f32>(sum) * inv)"));
    assert!(helper.contains("if (denom > 1025u)"));
    assert!(helper.contains("(sum + vec4<u32>(denom / 2u)) / vec4<u32>(denom)"));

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
