use super::*;

/// Independent re-derivation of `FiniteQuad::scalar`'s documented model
/// with an explicit ULP perturbation on each interpolation coefficient
/// before the tile-base and toward-zero evaluations.
fn scalar_perturbed(
    quad: &FiniteQuad,
    pixel: [i32; 2],
    base: f32,
    dx: f32,
    dy: f32,
    ulp_a: i64,
    ulp_b: i64,
) -> f32 {
    let [x0, y0, x1, y1] = quad.pixels;
    let w = x1 - x0;
    let h = y1 - y0;
    let reciprocal = reciprocal25(w * h);
    let narrow = |value: f32, ulp: i64| f32::from_bits(((value.to_bits() as i64) + ulp) as u32);
    let a = narrow((f64::from(dx) * h * reciprocal) as f32, ulp_a);
    let b = narrow((f64::from(dy) * w * reciprocal) as f32, ulp_b);
    let x = f64::from(pixel[0]) + 0.5;
    let y = f64::from(pixel[1]) + 0.5;
    let tx = pixel[0].div_euclid(32) as f64 * 32.;
    let ty = pixel[1].div_euclid(32) as f64 * 32.;
    let second = (x - x0) / w + (y - y0) / h >= 1.;
    let c = if second {
        f64::from(base + dx) + (tx - x1) * f64::from(a) + (ty - y0) * f64::from(b)
    } else {
        f64::from(base) + (tx - x0) * f64::from(a) + (ty - y0) * f64::from(b)
    } as f32;
    toward_zero((x - tx) * f64::from(a) + (y - ty) * f64::from(b) + f64::from(c))
}

/// Quantize one gradient parameter through the production dither, sample
/// and UNORM8 chain used by `SourcePlan::render`.
fn encoded_bytes(t: f32, dither: f32, gradient: &figma_gradient::LinearGradient) -> [u8; 4] {
    let sample = gradient.sample(t).unwrap();
    let mut c = sample.map(|v| (v + dither).abs().min(1.));
    c[3] = 1.;
    c.map(encode_unorm8)
}

fn linear_paint(stops: &[(&str, f64)]) -> Paint {
    serde_json::from_value(serde_json::json!({
        "kind": "linear",
        "color": "#000000",
        "angle": 0.,
        "stops": stops
            .iter()
            .map(|(color, offset)| serde_json::json!({"color": color, "offset": offset}))
            .collect::<Vec<_>>(),
    }))
    .unwrap()
}

/// The recorded admitted-coefficient counterexample quad (scope ledger
/// 2026-10-09) plus systematic non-square holdouts at both attachment
/// sides, including a near-full original512 attachment.
fn holdout_quads() -> Vec<FiniteQuad> {
    let recorded = FiniteQuad {
        pixels: [41.171875, 14.56640625, 281.06640625, 176.72265625],
        coverage: {
            let edge = |v: f64| (v - 0.5).ceil() as i32;
            let (l, t) = (edge(41.171875), edge(14.56640625));
            Rect::new(
                l,
                t,
                (edge(281.06640625) - l) as u32,
                (edge(176.72265625) - t) as u32,
            )
        },
    };
    let mut quads = vec![recorded];
    let shapes = [
        [0.02, 0.031, 0.71, 0.42],
        [0.31, 0.07, 0.44, 0.93],
        [0.0, 0.0, 1.0, 0.63],
        [0.17, 0.0, 0.63, 1.0],
        [0.0, 0.4, 1.0, 0.410_1],
    ];
    for side in [512, 1024] {
        for uv in shapes {
            if side == 1024 && uv[2] - uv[0] > 0.5 && uv[3] - uv[1] > 0.5 {
                continue;
            }
            if let Some(quad) = FiniteQuad::maybe(uv, side).unwrap() {
                quads.push(quad);
            }
        }
    }
    quads
}

/// The 1-ULP divergence recorded in the scope ledger is measured, not
/// waived: on the non-square counterexample quad a one-ULP coefficient
/// perturbation flips a dithered UNORM8 boundary pixel by 1/255. This test
/// pins the exact flip census on the holdout corpus so any change to the
/// coefficient model must consciously re-derive it. The census proves the
/// approximation class is externally observable in principle; it stayed
/// unobserved on all 72 real Figma samples.
#[test]
fn one_ulp_coefficient_divergence_census_is_pinned() {
    let paints = [
        linear_paint(&[("#000000", 0.), ("#ffffff", 1.)]),
        linear_paint(&[("#100f3f", 0.), ("#2bd9a0", 0.37), ("#ff8a30", 1.)]),
    ];
    let directions = [(1., 0.), (0.5, 0.5)];
    let mut evaluated = 0_u64;
    let mut flipped: Vec<(usize, [i32; 2])> = Vec::new();
    for (qi, quad) in holdout_quads().iter().enumerate() {
        for paint in &paints {
            let gradient = figma_gradient::from_paint(paint).unwrap();
            for (dx, dy) in directions {
                for y in quad.coverage.y..quad.coverage.bottom() {
                    for x in quad.coverage.x..quad.coverage.right() {
                        let dither = figma_gradient::dither_offset([x as u32, y as u32]).unwrap();
                        let t = quad.scalar([x, y], 0., dx, dy);
                        let expected = encoded_bytes(t, dither, &gradient);
                        for (ulp_a, ulp_b) in [(1, 0), (-1, 0), (0, 1), (0, -1)] {
                            if dx == 0. && ulp_a != 0 || dy == 0. && ulp_b != 0 {
                                continue;
                            }
                            let perturbed =
                                scalar_perturbed(quad, [x, y], 0., dx, dy, ulp_a, ulp_b);
                            let actual = encoded_bytes(perturbed, dither, &gradient);
                            let diffs = actual
                                .iter()
                                .zip(expected)
                                .map(|(a, e)| i32::from(*a) - i32::from(e))
                                .collect::<Vec<i32>>();
                            assert!(
                                diffs.iter().all(|d| d.abs() <= 1),
                                "perturbation moved a channel beyond 1/255 at quad {:?} pixel {:?}",
                                quad.pixels,
                                [x, y]
                            );
                            if diffs.iter().any(|d| *d != 0) && !flipped.contains(&(qi, [x, y])) {
                                flipped.push((qi, [x, y]));
                            }
                            evaluated += 1;
                        }
                    }
                }
            }
        }
    }
    // Census pinned on 2026-10-09: per-quad flipping-pixel counts over
    // both paints, both directions and four one-ULP perturbations —
    // 161 boundary pixels in 15,827,808 evaluations (~1/100k), each
    // flipping at most one quantization step. Index 0 is the recorded
    // scope-ledger counterexample quad. Any change to the coefficient
    // model must consciously re-derive this census.
    let total = holdout_quads().len();
    let mut counts = vec![0_usize; total];
    for (qi, _) in &flipped {
        counts[*qi] += 1;
    }
    assert_eq!(counts, [3, 4, 1, 17, 35, 0, 43, 1, 57, 0]);
    assert_eq!(evaluated, 15_827_808);
}

/// Pin the scope ledger's recorded model prediction for the counterexample
/// quad so a silent change to reciprocal25 or the narrowing order fails
/// here instead of quietly redefining the holdout.
#[test]
fn recorded_counterexample_reproduces_predicted_model_bits() {
    let quad = holdout_quads()[0].clone();
    let [x0, y0, x1, y1] = quad.pixels;
    let w = x1 - x0;
    let h = y1 - y0;
    let a = (1. * h * reciprocal25(w * h)) as f32;
    assert_eq!(a.to_bits(), 0x3b88_97e7);
    assert_eq!(
        scalar_perturbed(&quad, [quad.coverage.x, quad.coverage.y], 0., 1., 0., 0, 0),
        quad.scalar([quad.coverage.x, quad.coverage.y], 0., 1., 0.)
    );
}
