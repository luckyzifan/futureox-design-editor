use super::{Pixel, Point, Surface, Transform, effects, over};

pub(super) fn apply_noise_surface(
    surface: &mut Surface,
    fx: &crate::scene::Effect,
    m: Transform,
    color_management: Option<crate::color::ColorSettings>,
    compatible: bool,
) -> Result<(), String> {
    let inv = m.inverse_composed(surface.rect)?;
    if let Some(np) = &fx.noise {
        let primary = crate::color::pixel(color_management, &fx.color, fx.opacity as f32)?;
        let secondary = match np.secondary_color.as_deref() {
            Some(sc) => crate::color::pixel(color_management, sc, fx.opacity as f32)?,
            None => Pixel::rgba(1., 1., 1., (fx.opacity as f32).clamp(0., 1.)),
        };
        let seed = np.seed.unwrap_or(7);
        let sx = np.noise_size[0].max(0.001);
        let sy = np.noise_size[1].max(0.001);
        // `amount` is the authored/UI density field. Older importers kept it in
        // sync with noise.density; honour amount so editing either control or
        // an authored document changes the rendered grain.
        let density = fx.amount.clamp(0., 1.) as f32;
        let blend_mode = crate::blend::BlendMode::from_name(fx.effective_blend());
        for y in surface.rect.y..surface.rect.bottom() {
            for x in surface.rect.x..surface.rect.right() {
                let i = surface.rect.index(x, y).expect("noise");
                let p = surface.pixels[i];
                if p.0[3] <= 0. || density <= 0. {
                    continue;
                }
                let q = inv.point(Point::new(f64::from(x) + 0.5, f64::from(y) + 0.5));
                let cx = (q.x / sx).floor() as i32;
                let cy = (q.y / sy).floor() as i32;
                if density < 1. && effects::noise(cx, cy, seed ^ 0x9e37_79b9) >= density {
                    continue;
                }
                let source = match np.mode.as_str() {
                    "monotone" => {
                        let v = effects::noise(cx, cy, seed ^ 0x517c_c1b7);
                        primary.opacity(v * p.0[3])
                    }
                    "duotone" => {
                        let sel = effects::noise(cx, cy, seed ^ 0x2c1b_3c6d);
                        let v = 0.5 + 0.5 * effects::noise(cx, cy, seed ^ 0x517c_c1b7);
                        let chosen = if sel < 0.5 { primary } else { secondary };
                        chosen.opacity(v * p.0[3])
                    }
                    _ => {
                        let r = effects::noise(cx, cy, seed ^ 0x1111_1111);
                        let g = effects::noise(cx, cy, seed ^ 0x2222_2222);
                        let b = effects::noise(cx, cy, seed ^ 0x3333_3333);
                        let [r, g, b] = match color_management {
                            Some(settings) => {
                                let w = settings.to_working(
                                    [f64::from(r), f64::from(g), f64::from(b)],
                                    crate::color::ColorSpace::Srgb,
                                );
                                [w[0] as f32, w[1] as f32, w[2] as f32]
                            }
                            None => [r, g, b],
                        };
                        Pixel::rgba(r, g, b, (fx.opacity as f32).clamp(0., 1.) * p.0[3])
                    }
                };
                let source = if compatible {
                    source.rgba8_quantized()
                } else {
                    source
                };
                surface.pixels[i] = crate::blend::over_mode(p, source, blend_mode);
            }
        }
        return Ok(());
    }
    for y in surface.rect.y..surface.rect.bottom() {
        for x in surface.rect.x..surface.rect.right() {
            let i = surface.rect.index(x, y).expect("noise");
            let p = surface.pixels[i];
            let q = inv.point(Point::new(f64::from(x) + 0.5, f64::from(y) + 0.5));
            let density = fx.amount.max(0.01);
            let v = effects::noise(
                (q.x * density).floor() as i32,
                (q.y * density).floor() as i32,
                7,
            );
            let source = Pixel::rgba(v, v, v, fx.opacity as f32 * p.0[3]);
            surface.pixels[i] = over(
                p,
                if compatible {
                    source.rgba8_quantized()
                } else {
                    source
                },
                "soft-light",
            );
        }
    }
    Ok(())
}
