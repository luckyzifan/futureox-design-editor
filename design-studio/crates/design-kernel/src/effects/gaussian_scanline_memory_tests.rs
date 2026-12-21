use super::*;
use crate::memory::Budget;

#[test]
fn gaussian_region_matches_full_domain_bits_at_edges_and_negative_origins() {
    let domain = Rect::new(-19, -27, 71, 63);
    let mut source = Surface::new(domain).unwrap();
    for (i, p) in source.pixels.iter_mut().enumerate() {
        *p = Pixel(std::array::from_fn(|c| {
            ((i * 73 + c * 19) % 1024) as f32 / 1023.
        }));
    }
    for sigma in [0., 0.09, 0.5, 1., 2.25, 7.5] {
        let reference = blur(&source, sigma).unwrap();
        for output in [
            Rect::new(-19, -27, 13, 11),
            Rect::new(-3, -4, 17, 19),
            Rect::new(40, 29, 12, 7),
        ] {
            let actual = gaussian_region(&source, domain, output, sigma).unwrap();
            let owned = copy_region(&source, actual.rect).unwrap();
            let capacity = owned.pixels.capacity();
            let owned = blur_owned_capture(owned, output, sigma).unwrap();
            assert_eq!(owned.rect, output);
            assert_eq!(owned.pixels.capacity(), capacity);
            for y in output.y..output.bottom() {
                for x in output.x..output.right() {
                    let expected = reference.at(x, y).0.map(f32::to_bits);
                    assert_eq!(actual.at(x, y).0.map(f32::to_bits), expected);
                    assert_eq!(
                        owned.at(x, y).0.map(f32::to_bits),
                        expected,
                        "sigma={sigma} ({x},{y})",
                    );
                }
            }
        }
    }
}

#[test]
#[ignore = "large real CPU high-zoom regression; run explicitly"]
fn high_zoom_shadow_renders_at_3200_percent_under_production_budget() {
    use crate::renderer::{Engine, RenderOptions};
    use serde_json::json;
    let mut engine = Engine::new();
    engine.load_document(&json!({
        "schemaVersion":5,"id":"d","name":"Shadow budget",
        "pages":[{"id":"p","name":"p","children":["a"],"background":"#ffffff"}],
        "nodes":{"a":{"id":"a","kind":"rectangle","transform":[1,0,0,1,70,80],
            "width":700,"height":570,"fills":[{"kind":"solid","color":"#8073dd"}],
            "effects":[{"kind":"shadow","radius":8,"x":0,"y":8,"spread":0,"color":"#172033","opacity":0.25}]}}
    }).to_string()).unwrap();
    let options: RenderOptions = serde_json::from_value(json!({
        "pageId":"p","width":640,"height":480,"transparent":false,
        "rasterProfile":"analytic","view":{"zoom":32,"x":320-150*32,"y":240-140*32}
    }))
    .unwrap();
    let pixels = engine.render(&options).unwrap();
    assert_eq!(pixels.len(), 640 * 480 * 4);
    let ledger = engine.compositing_ledger();
    assert_eq!(ledger.budget_rejections, 0);
    assert!(ledger.scene_peak_bytes <= crate::memory::COMPOSITING_BYTES);
    eprintln!("3200% direct peak={} bytes", ledger.scene_peak_bytes);
    let crop = engine
        .render_device_rect(&options, 213, 157, 31, 27)
        .unwrap();
    for row in 0..27 {
        assert_eq!(
            &crop[row * 31 * 4..(row + 1) * 31 * 4],
            &pixels[((row + 157) * 640 + 213) * 4..((row + 157) * 640 + 244) * 4]
        );
    }
    let _frame = engine.render_tiled_frame(&options, None).unwrap();
    assert_eq!(engine.compositing_ledger().budget_rejections, 0);
}

#[test]
fn consuming_shadow_color_matches_bilinear_reference_for_all_directions() {
    let mut source = Surface::new(Rect::new(-7, 13, 19, 17)).unwrap();
    for (i, p) in source.pixels.iter_mut().enumerate() {
        *p = Pixel([0., 0., 0., ((i * 71) % 256) as f32 / 255.]);
    }
    for dx in [-23., -1.25, -0.2, 0., 0.125, 2., 37.] {
        for dy in [-20., -2., -0.125, 0., f64::MIN_POSITIVE, 0.2, 1.25, 21.] {
            for inner in [false, true] {
                let color = Pixel::rgba(0.1, 0.7, 0.3, 0.37);
                let expected = color_shadow_linear(&source, &source, color, dx, dy, inner).unwrap();
                let actual = color_shadow_linear_owned(
                    &source,
                    source.try_clone().unwrap(),
                    color,
                    dx,
                    dy,
                    inner,
                )
                .unwrap();
                for (a, b) in actual.pixels.iter().zip(&expected.pixels) {
                    assert_eq!(
                        a.0.map(f32::to_bits),
                        b.0.map(f32::to_bits),
                        "dx={dx}, dy={dy}, inner={inner}"
                    );
                }
            }
        }
    }
}

#[test]
fn opaque_shadow_shortcut_preserves_the_painters_normal_source_over() {
    let mut source = Surface::new(Rect::new(-7, 13, 19, 17)).unwrap();
    for (i, p) in source.pixels.iter_mut().enumerate() {
        let a = if i % 7 == 0 {
            1.
        } else {
            ((i * 71) % 256) as f32 / 255.
        };
        *p = Pixel([0.13 * a, 0.57 * a, 0.91 * a, a]);
    }
    let color = Pixel::rgba(0.1, 0.7, 0.3, 0.37);
    for (dx, dy) in [
        (-23., -20.),
        (-1.25, 2.),
        (0., 0.),
        (0.125, -0.2),
        (37., 21.),
    ] {
        let alpha = source.try_clone().unwrap();
        let mut expected = color_shadow_linear(&source, &alpha, color, dx, dy, false).unwrap();
        let mut actual =
            color_shadow_linear_owned_impl(&source, alpha, color, dx, dy, false, true).unwrap();
        expected.composite_unmasked(&source, "normal", 1.);
        actual.composite_unmasked(&source, "normal", 1.);
        for (a, b) in actual.pixels.iter().zip(&expected.pixels) {
            assert_eq!(a.0.map(f32::to_bits), b.0.map(f32::to_bits));
        }
    }
}

#[cfg(not(target_arch = "wasm32"))]
#[test]
fn shadow_gaussian_fits_two_surfaces_plus_scanline_without_quality_change() {
    let rect = Rect::new(-31, 11, 64, 48);
    let surface_bytes = 64 * 48 * std::mem::size_of::<Pixel>();
    let largest_radius = gaussian_box_radii(4.).unwrap().into_iter().max().unwrap() as usize;
    let limit = 2 * surface_bytes + (64 + 2 * largest_radius + 1) * size_of::<f32>();
    let budget = Budget::new(limit);
    let mut source = Surface::new_in(rect, &budget).unwrap();
    for (i, p) in source.pixels.iter_mut().enumerate() {
        *p = Pixel([0.2, 0.1, 0.3, ((i * 17) % 256) as f32 / 255.]);
    }
    // The original clone + out-of-place pass cannot fit this bound.
    let alpha = source.try_clone().unwrap();
    assert!(futureox_design_color::box_filter::reference_box_pass(&alpha, 8, true).is_err());
    drop(alpha);
    let actual = shadow_alpha(&source, BlurFilter::Gaussian(4.), 0., false).unwrap();
    let mut expected = Surface::new(rect).unwrap();
    for (dst, src) in expected.pixels.iter_mut().zip(&source.pixels) {
        *dst = Pixel([0., 0., 0., src.0[3]]);
    }
    for radius in gaussian_box_radii(4.).unwrap() {
        expected =
            futureox_design_color::box_filter::reference_box_pass(&expected, radius as i32, true)
                .unwrap();
        expected =
            futureox_design_color::box_filter::reference_box_pass(&expected, radius as i32, false)
                .unwrap();
    }
    for (a, b) in actual.pixels.iter().zip(&expected.pixels) {
        assert_eq!(a.0.map(f32::to_bits), b.0.map(f32::to_bits));
    }
    assert!(budget.usage().peak_bytes <= limit);
    drop(actual);
    drop(source);
    assert_eq!(budget.usage().live_bytes, 0);
}

#[test]
fn tent_on_content_union_matches_padded_halo_inside_the_viewport() {
    let viewport = Rect::new(0, 0, 48, 40);
    let content = Rect::new(10, 12, 16, 10);
    let padded = content.expand(30);
    let mut full = Surface::new(padded).unwrap();
    for y in content.y..content.bottom() {
        for x in content.x..content.right() {
            full.pixels[full.rect.index(x, y).unwrap()] = Pixel([0.2, 0.3, 0.4, 1.]);
        }
    }
    let blurred = linear_tent_blur(&full, 18.5, false).unwrap();
    let union = content.union(viewport);
    let mut tight = Surface::new(union).unwrap();
    for y in content.y..content.bottom() {
        for x in content.x..content.right() {
            tight.pixels[tight.rect.index(x, y).unwrap()] = Pixel([0.2, 0.3, 0.4, 1.]);
        }
    }
    let blurred_tight = linear_tent_blur(&tight, 18.5, false).unwrap();
    for y in viewport.y..viewport.bottom() {
        for x in viewport.x..viewport.right() {
            assert_eq!(
                blurred.at(x, y).0.map(f32::to_bits),
                blurred_tight.at(x, y).0.map(f32::to_bits),
                "{x},{y}"
            );
        }
    }
}

#[cfg(test)]
mod wide_shadow_prefix_tests {
    use crate::{
        blend::{Pixel, Surface},
        effects,
        math::Rect,
        rational_filter::RationalKernel,
    };

    fn direct(source: &Surface, radius: f64) -> Surface {
        let kernel = RationalKernel::tent(radius).unwrap();
        let reach = kernel.reach() as i32;
        let mut expected = source.try_clone().unwrap();
        let mut taps = vec![0.; kernel.reach() * 2 + 1];
        for horizontal in [true, false] {
            let rect = expected.rect;
            let mut out = Surface::new(rect).unwrap();
            for y in rect.y..rect.bottom() {
                for x in rect.x..rect.right() {
                    let mut value = [0.; 4];
                    for (channel, sample) in value.iter_mut().enumerate() {
                        for (index, tap) in taps.iter_mut().enumerate() {
                            let delta = index as i32 - reach;
                            let (sx, sy) = if horizontal {
                                (x + delta, y)
                            } else {
                                (x, y + delta)
                            };
                            *tap = expected.at(sx, sy).0[channel];
                        }
                        *sample = kernel.convolve(&taps).unwrap();
                    }
                    out.pixels[rect.index(x, y).unwrap()] = Pixel(value);
                }
            }
            expected = out;
        }
        expected
    }

    #[test]
    fn wide_shadow_radii_keep_exact_bits_through_the_q64_prefix() {
        for radius in [64., 128.5, 256., 384.] {
            assert!(
                RationalKernel::tent(radius)
                    .unwrap()
                    .q64_prefix(radius)
                    .is_some(),
                "{radius}"
            );
            let mut source = Surface::new(Rect::new(-4, 2, 64, 3)).unwrap();
            for x in 12..40 {
                source.pixels[64 + x] = Pixel([0.35, -0.5, 1., 0.125]);
            }
            let actual = effects::linear_tent_blur(&source, radius, false).unwrap();
            let expected = direct(&source, radius);
            for (index, (got, want)) in actual.pixels.iter().zip(&expected.pixels).enumerate() {
                assert_eq!(
                    got.0.map(f32::to_bits),
                    want.0.map(f32::to_bits),
                    "r={radius} pixel={index}"
                );
            }
        }
    }
}
