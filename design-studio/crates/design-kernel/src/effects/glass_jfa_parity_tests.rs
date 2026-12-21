use super::*;

fn reference_glass_unmasked(
    backdrop: &Surface,
    mask: &Surface,
    material: crate::material::GlassMaterial,
    rgba8: bool,
) -> Surface {
    let depth = material.depth;
    let refraction = material.refraction;
    let light = material.light;
    let r = backdrop.rect;
    let mut field = vec![[-1_i32; 2]; r.pixels()];
    for y in 0..r.h as i32 {
        for x in 0..r.w as i32 {
            if mask.at(r.x + x, r.y + y).0[3] <= 0.5 {
                field[y as usize * r.w as usize + x as usize] = [x, y];
            }
        }
    }
    let mut step = r.w.max(r.h).max(1).next_power_of_two() / 2;
    let mut next = field.clone();
    while step >= 1 {
        for y in 0..r.h as i32 {
            for x in 0..r.w as i32 {
                let mut best = [-1, -1];
                let mut score = f32::INFINITY;
                for dy in [-1, 0, 1] {
                    for dx in [-1, 0, 1] {
                        let (sx, sy) = (x + dx * step as i32, y + dy * step as i32);
                        if sx < 0 || sy < 0 || sx >= r.w as i32 || sy >= r.h as i32 {
                            continue;
                        }
                        let p = field[sy as usize * r.w as usize + sx as usize];
                        if p[0] < 0 {
                            continue;
                        }
                        let a = (x - p[0]) as f32;
                        let b = (y - p[1]) as f32;
                        let d = a * a + b * b;
                        if d < score {
                            score = d;
                            best = p;
                        }
                    }
                }
                next[y as usize * r.w as usize + x as usize] = best;
            }
        }
        std::mem::swap(&mut field, &mut next);
        step /= 2;
    }
    let distance = |x: i32, y: i32| {
        let p = if x < 0 || y < 0 || x >= r.w as i32 || y >= r.h as i32 {
            [0, 0]
        } else {
            field[y as usize * r.w as usize + x as usize]
        };
        if p[0] < 0 {
            return 1_000_000_f32;
        }
        let a = (x - p[0]) as f32;
        let b = (y - p[1]) as f32;
        (a * a + b * b).sqrt()
    };
    let mut result = backdrop.try_clone().unwrap();
    for y in 0..r.h as i32 {
        for x in 0..r.w as i32 {
            let d = distance(x, y);
            let gx = distance(x + 1, y) - distance(x - 1, y);
            let gy = distance(x, y + 1) - distance(x, y - 1);
            if material.modern {
                let pixel = crate::material::glass_pixel(
                    backdrop,
                    [r.x + x, r.y + y],
                    d,
                    [gx, gy],
                    material,
                    !rgba8,
                );
                result.pixels[y as usize * r.w as usize + x as usize] = if rgba8 {
                    pixel.rgba8_quantized()
                } else {
                    pixel
                };
                continue;
            }
            let len = (gx * gx + gy * gy).sqrt().max(1e-5);
            let factor = (1. - d / depth.max(4.)).clamp(0., 1.);
            let px = (r.x + x) as f32 + 0.5 + gx / len * refraction * factor * factor;
            let py = (r.y + y) as f32 + 0.5 + gy / len * refraction * factor * factor;
            let highlight = (gx - gy).abs() / len * factor * light * 0.25;
            if rgba8 {
                let sampled = backdrop.sample_rgba8(f64::from(px), f64::from(py));
                let light = Pixel::rgba(1., 1., 1., highlight).rgba8_quantized();
                result.pixels[y as usize * r.w as usize + x as usize] =
                    sampled.over_rgba8(light, 1.);
                continue;
            }
            let pixel = crate::blend::over(
                backdrop.sample_linear(f64::from(px), f64::from(py)),
                Pixel::rgba(1., 1., 1., highlight),
                "normal",
            );
            result.pixels[y as usize * r.w as usize + x as usize] = pixel;
        }
    }
    result
}

fn bits(surface: &Surface) -> Vec<[u32; 4]> {
    surface
        .pixels
        .iter()
        .map(|p| p.0.map(f32::to_bits))
        .collect()
}

#[test]
fn optimized_jump_flood_and_distance_map_match_the_scalar_reference_bits() {
    let materials = [
        crate::material::GlassMaterial {
            scale: 3.5,
            depth: 8.,
            refraction: 12.,
            light: 0.65,
            dispersion: 0.,
            direction: [0., 0.],
            splay: 0.,
            modern: false,
            sketch: false,
            center: [f32::NAN; 2],
            device_scale: 1.,
        },
        crate::material::GlassMaterial {
            scale: 2.25,
            depth: 7.,
            refraction: 0.8,
            light: 0.3,
            dispersion: 0.16,
            direction: [0.6, -0.8],
            splay: 0.25,
            modern: true,
            sketch: false,
            center: [f32::NAN; 2],
            device_scale: 2.25,
        },
        crate::material::GlassMaterial {
            scale: 2.25,
            depth: 7.,
            refraction: 0.8,
            light: 0.3,
            dispersion: 0.16,
            direction: [0., 0.],
            splay: 0.,
            modern: true,
            sketch: true,
            center: [15.5, 12.5],
            device_scale: 2.25,
        },
    ];
    for (w, h, origin) in [(17, 13, (-3, 5)), (32, 19, (11, -7)), (9, 9, (0, 0))] {
        for mask_case in 0..4 {
            for rgba8 in [false, true] {
                let rect = Rect::new(origin.0, origin.1, w, h);
                let mut backdrop = Surface::new(rect).unwrap();
                let pixels = backdrop.pixels.len().max(1);
                for (i, p) in backdrop.pixels.iter_mut().enumerate() {
                    let t = i as f32 / (pixels - 1) as f32;
                    *p = Pixel([
                        (0.05 + 0.8 * t).clamp(0., 1.),
                        (0.85 - 0.6 * t).clamp(0., 1.),
                        (0.2 + 0.55 * ((i * 29 % 97) as f32 / 96.)).clamp(0., 1.),
                        if i % 11 == 0 { 0.75 } else { 1. },
                    ]);
                }
                let mut mask = Surface::new(rect).unwrap();
                for y in 0..h as i32 {
                    for x in 0..w as i32 {
                        let inside = match mask_case {
                            0 => {
                                (x as f32 - w as f32 / 2.).powi(2)
                                    + (y as f32 - h as f32 / 2.).powi(2)
                                    < (w.min(h) as f32 / 2.4).powi(2)
                            }
                            1 => true,
                            2 => (x + y) % 3 != 0,
                            _ => false,
                        };
                        mask.pixels[y as usize * w as usize + x as usize] =
                            Pixel([inside as u8 as f32; 4]);
                    }
                }
                for (mi, material) in materials.iter().enumerate() {
                    let expected = reference_glass_unmasked(&backdrop, &mask, *material, rgba8);
                    let actual = glass_unmasked(&backdrop, &mask, *material, rgba8).unwrap();
                    assert_eq!(
                        bits(&actual),
                        bits(&expected),
                        "size={w}x{h} origin={origin:?} mask={mask_case} rgba8={rgba8} material={mi}"
                    );
                }
            }
        }
    }
}
