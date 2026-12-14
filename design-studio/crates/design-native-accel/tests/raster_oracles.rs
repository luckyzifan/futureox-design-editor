//! Differential coverage for the public native dispatch, including short
//! scalar rows, independent source and destination offsets and tail pixels.
use futureox_design_native_accel::pixel_simd::{
    composite_over_normal_f32x4, composite_over_normal_opacity_f32x4,
    scalar_composite_over_normal_f32x4, scalar_composite_over_normal_opacity_f32x4,
};

#[test]
fn source_over_matches_scalar_bits_across_a_million_pixels_and_guards() {
    let mut state = 0xb3c1_75d9u32;
    let mut sample = || {
        state ^= state << 13;
        state ^= state >> 17;
        state ^= state << 5;
        match state & 63 {
            0 => -0.0,
            1 => 1.0,
            2 => f32::from_bits(1),
            3 => 0.0,
            _ => (state as i32 as f32) / 1_073_741_824.,
        }
    };
    let mut pixels = 0;
    for row in 0..4096 {
        let len = if row < 32 { row } else { 256 + row % 63 };
        let src_offset = row % 16;
        let dst_offset = row / 16 % 16;
        let mut make_row = || {
            (0..len + 16)
                .map(|_| {
                    let alpha = sample().abs().min(1.);
                    [sample() * alpha, sample() * alpha, sample() * alpha, alpha]
                })
                .collect::<Vec<_>>()
        };
        let source = make_row();
        let src = &source[src_offset..src_offset + len];
        let mut actual = make_row();
        let mut expected = actual.clone();
        let span = dst_offset..dst_offset + len;
        if row % 5 == 0 {
            composite_over_normal_f32x4(&mut actual[span.clone()], src);
            scalar_composite_over_normal_f32x4(&mut expected[span], src);
        } else {
            let opacity = [0., 0.375, f32::from_bits(1), 0.999_999_94][row % 5 - 1];
            composite_over_normal_opacity_f32x4(&mut actual[span.clone()], src, opacity);
            scalar_composite_over_normal_opacity_f32x4(&mut expected[span], src, opacity);
        }
        // Include the guard pixels on both sides of the destination.
        for (index, (a, b)) in actual.iter().zip(expected).enumerate() {
            assert_eq!(
                a.map(f32::to_bits),
                b.map(f32::to_bits),
                "row {row} pixel {index}"
            );
        }
        pixels += len;
    }
    assert!(pixels > 1_000_000);
}
