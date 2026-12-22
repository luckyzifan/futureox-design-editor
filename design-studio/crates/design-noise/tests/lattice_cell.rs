// Exercise cold lookups, hits, cell crossings and returns using the public
// uncached gradient as an independent reference for every lattice corner.
use futureox_design_noise::{Quality, Sample, displacement_with_reciprocal, gradient};

fn reference(q: [f32; 2], frequency: [f32; 2], radius: f32) -> Sample {
    let mut quality = Quality::default();
    let mut offset = [0.0; 2];
    for (channel, result) in offset.iter_mut().enumerate() {
        let mut p = [q[0] * frequency[0], q[1] * frequency[1]];
        let mut amplitude = 1.;
        for octave in 0..3 {
            let base = p.map(f32::floor);
            let x = p[0] - base[0];
            let y = p[1] - base[1];
            let [a, b, c, d] = [[0., 0.], [1., 0.], [0., 1.], [1., 1.]].map(|[dx, dy]| {
                let sample = gradient([base[0] + dx, base[1] + dy], channel, octave).unwrap();
                quality.sine_grid_samples += sample.quality.sine_grid_samples;
                quality.sine_residual_samples += sample.quality.sine_residual_samples;
                quality.sine_interpolated_samples += sample.quality.sine_interpolated_samples;
                quality.normalizations += sample.quality.normalizations;
                (y - dy).mul_add(sample.offset[1], (x - dx) * sample.offset[0])
            });
            let ease = |t: f32| t * t * (3. - 2. * t);
            let upper = (b - a).mul_add(ease(x), a);
            let lower = (d - c).mul_add(ease(x), c);
            *result += (lower - upper).mul_add(ease(y), upper) * amplitude;
            p = p.map(|v| v * 2.);
            amplitude *= 0.5;
        }
        *result *= radius;
    }
    Sample { offset, quality }
}

#[test]
fn repeated_texture_samples_match_every_uncached_gradient_and_quality_counter() {
    for frequency in [[0.01, 0.01], [0.5, 0.25], [1.0, 1.0]] {
        for i in -256..=256 {
            let x = i as f32 * 0.125;
            let q = [x, x * -0.25];
            let expected = reference(q, frequency, 12.);
            for _ in 0..2 {
                let actual = displacement_with_reciprocal(q, frequency, 12.).unwrap();
                assert_eq!(
                    actual.offset.map(f32::to_bits),
                    expected.offset.map(f32::to_bits)
                );
                assert_eq!(actual.quality, expected.quality);
            }
        }
    }
}
