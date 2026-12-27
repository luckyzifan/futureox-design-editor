//! Bounded row preparation for the macOS motion compositor. Every band is
//! evaluated by the existing displacement kernel in absolute device space.
use super::{Frame, Surface, upload_float_bytes};
use futureox_design_kernel::{
    material::texture_field_at,
    math::{Rect, Transform},
    scanline_parallel,
    scene::TextureParameters,
};

fn bands_for(rect: Rect, transform: Transform) -> usize {
    let pixels = u64::from(rect.w) * u64::from(rect.h);
    // Never split around a field bound, a recovery inverse whose acceptance
    // depends on the full extent, or a serial/cancellation-sensitive scope.
    if pixels > 16_777_216 / 4
        || rect.checked_right().is_none()
        || rect.checked_bottom().is_none()
        || transform.inverse().is_err()
        || !scanline_parallel::worth(pixels, rect.h)
    {
        return 1;
    }
    scanline_parallel::workers().min(4)
}

fn prepare(
    rect: Rect,
    amount: f64,
    params: &TextureParameters,
    transform: Transform,
    center: [f64; 2],
    count: usize,
) -> Result<Vec<Vec<f32>>, String> {
    let height = rect.h.div_ceil(count as u32);
    let mut rows = Vec::new();
    for start in (0..rect.h).step_by(height as usize) {
        let part = Rect::new(
            rect.x,
            rect.y + start as i32,
            rect.w,
            height.min(rect.h - start),
        );
        rows.push((part, None));
    }
    // Resolve in row order even if later threads encounter an error first.
    // No write or GPU allocation can escape a partially generated field.
    scanline_parallel::run_bands(rows.iter_mut().collect(), true, |_, (part, slot), _| {
        *slot = Some(texture_field_at(*part, amount, params, transform, center));
        Ok::<_, String>(())
    })?;
    rows.into_iter()
        .map(|(_, slot)| slot.ok_or_else(|| "Incomplete texture parameter field".to_owned())?)
        .collect()
}

impl Frame<'_> {
    pub(crate) fn texture_displacement(
        &mut self,
        rect: Rect,
        amount: f64,
        params: &TextureParameters,
        transform: Transform,
        center: [f64; 2],
    ) -> Result<Surface, String> {
        let count = if self.motion_crop {
            bands_for(rect, transform)
        } else {
            1
        };
        if count < 2 {
            let values = texture_field_at(rect, amount, params, transform, center)?;
            return self.upload_parameters(rect, &values);
        }
        let rows = prepare(rect, amount, params, transform, center, count)?;
        let stride = rect.w as usize * 4;
        let valid = rows
            .iter()
            .all(|v| v.len() % stride == 0 && v.iter().all(|x| x.is_finite()));
        if !valid || rows.iter().map(Vec::len).sum::<usize>() != stride * rect.h as usize {
            return Err("Invalid material parameter upload".into());
        }
        let out = self.acquire_impl(rect, false, true)?;
        let mut y = 0;
        for values in rows {
            let h = (values.len() / stride) as u32;
            self.gpu.queue.write_texture(
                wgpu::TexelCopyTextureInfo {
                    texture: &self.textures[out.id].texture,
                    mip_level: 0,
                    origin: wgpu::Origin3d { x: 0, y, z: 0 },
                    aspect: wgpu::TextureAspect::All,
                },
                upload_float_bytes(&values).as_ref(),
                wgpu::TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(rect.w * 16),
                    rows_per_image: Some(h),
                },
                wgpu::Extent3d {
                    width: rect.w,
                    height: h,
                    depth_or_array_layers: 1,
                },
            );
            y += h;
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn displacement_bands_preserve_global_phase_and_sign_bits() {
        let rect = Rect::new(-11, 17, 31, 13);
        let transform = Transform([1.25, 0.125, -0.375, 0.75, 7.75, -2.25]);
        for kind in [None, Some("perlin"), Some("gabor")] {
            let params = TextureParameters {
                noise_size: [2., 3.],
                clip_to_shape: true,
                noise: kind.map(String::from),
            };
            let whole = texture_field_at(rect, 4., &params, transform, [7., 5.]).unwrap();
            for n in [2, 3, 4] {
                let split = prepare(rect, 4., &params, transform, [7., 5.], n).unwrap();
                assert!(
                    split
                        .iter()
                        .flatten()
                        .map(|x| x.to_bits())
                        .eq(whole.iter().map(|x| x.to_bits()))
                );
            }
        }
    }
    #[test]
    fn workers_cannot_split_around_validation_or_host_limits() {
        let t = Transform([1., 0., 0., 1., 0., 0.]);
        assert_eq!(bands_for(Rect::new(0, 0, 4096, 1025), t), 1);
        assert_eq!(bands_for(Rect::new(i32::MAX, 0, 1024, 1024), t), 1);
        assert_eq!(
            bands_for(Rect::new(0, 0, 1024, 1024), Transform([0.; 6])),
            1
        );
        let _serial = scanline_parallel::ForceSerial::new();
        assert_eq!(bands_for(Rect::new(0, 0, 1024, 1024), t), 1);
    }
}
