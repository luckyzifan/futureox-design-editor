//! Copy mapped rows directly into their final host allocation. Typed reads
//! never transfer ownership of a u8 allocation to an f32 allocator.
use futureox_design_kernel::native_accel;

pub(super) trait Channel: Sized {
    fn append(
        mapped: &[u8],
        stride: usize,
        row_bytes: usize,
        rows: usize,
        output: &mut Vec<Self>,
    ) -> Result<(), String>;
}

impl Channel for u8 {
    fn append(
        mapped: &[u8],
        stride: usize,
        row_bytes: usize,
        rows: usize,
        output: &mut Vec<Self>,
    ) -> Result<(), String> {
        native_accel::append_strided_rows(mapped, stride, row_bytes, rows, output)?;
        Ok(())
    }
}

#[cfg(windows)]
impl Channel for f32 {
    fn append(
        mapped: &[u8],
        stride: usize,
        row_bytes: usize,
        rows: usize,
        output: &mut Vec<Self>,
    ) -> Result<(), String> {
        if stride == 0
            || !row_bytes.is_multiple_of(16)
            || row_bytes > stride
            || stride.checked_mul(rows) != Some(mapped.len())
        {
            return Err("Invalid GPU float row layout".into());
        }
        let copy = |target: &mut Vec<f32>, bytes: &[u8]| {
            if let Some(values) = native_accel::f32_le_slice(bytes) {
                target.extend_from_slice(values);
            } else {
                target.extend(
                    bytes
                        .as_chunks::<4>()
                        .0
                        .iter()
                        .copied()
                        .map(f32::from_le_bytes),
                );
            }
        };
        if stride == row_bytes {
            copy(output, mapped);
        } else {
            for row in mapped.chunks_exact(stride) {
                copy(output, &row[..row_bytes]);
            }
        }
        Ok(())
    }
}

pub(super) fn managed(
    owned: Vec<f32>,
    settings: futureox_design_kernel::color::ColorSettings,
) -> Result<(Vec<u8>, Option<Vec<f32>>), String> {
    if !native_accel::vector_color_simd::f32_all_finite(&owned) {
        return Err("Non-finite GPU float output".into());
    }
    let bytes = if !settings.uses_encoded_p3() {
        let mut bytes = vec![0_u8; owned.len()];
        futureox_design_kernel::encode_srgb_rgba8_f32(&owned, &mut bytes);
        bytes
    } else {
        let transform = settings.prepare_output(Default::default());
        owned
            .chunks_exact(4)
            .flat_map(|p| {
                transform
                    .apply(futureox_design_kernel::blend::Pixel([
                        p[0], p[1], p[2], p[3],
                    ]))
                    .map(|v| (v.clamp(0., 1.) * 255.).round_ties_even() as u8)
            })
            .collect()
    };
    Ok((bytes, Some(owned)))
}

#[cfg(all(windows, test))]
mod tests {
    use super::super::{Frame, NativeGpu, Rect};
    use super::Channel;

    #[tokio::test]
    #[ignore = "real Windows DX12 and Vulkan adapters"]
    async fn windows_float_readback_matches_padded_and_tight_uploads() {
        for api in [wgpu::Backends::DX12, wgpu::Backends::VULKAN] {
            let mut gpu = NativeGpu::new(api).await.unwrap();
            eprintln!("{api:?} {:?}", gpu.description().device_type);
            for (width, height) in [(96u32, 73u32), (1025, 2049)] {
                let rect = Rect::new(0, 0, width, height);
                let data: Vec<_> = (0..width * height)
                    .flat_map(|i| [-0.0, (i as f32) / 32., -0.25, 1.0])
                    .collect();
                let bytes = futureox_design_kernel::native_accel::f32_le_bytes(&data).unwrap();
                for pipelined in [false, true] {
                    gpu.pipelined_readback = pipelined;
                    let mut frame = Frame::new(&gpu, &[], None, true, false);
                    let surface = frame.acquire(rect).unwrap();
                    gpu.queue.write_texture(
                        wgpu::TexelCopyTextureInfo {
                            texture: &frame.textures[surface.id].texture,
                            mip_level: 0,
                            origin: wgpu::Origin3d::ZERO,
                            aspect: wgpu::TextureAspect::All,
                        },
                        bytes,
                        wgpu::TexelCopyBufferLayout {
                            offset: 0,
                            bytes_per_row: Some(width * 16),
                            rows_per_image: Some(height),
                        },
                        wgpu::Extent3d {
                            width,
                            height,
                            depth_or_array_layers: 1,
                        },
                    );
                    let values = frame.read_surface(surface).unwrap();
                    assert!(
                        futureox_design_kernel::native_accel::f32_le_bytes(&values).unwrap()
                            == bytes
                    );
                }
            }
        }
    }

    #[test]
    fn direct_float_bands_preserve_exact_bits_and_strip_padding() {
        let bits = [0x80000000u32, 0x40a00000, 1, 0x7fc00002];
        let pixel = bits.map(u32::to_le_bytes).concat();
        for stride in [16, 256] {
            for offset in [0, 1, 3] {
                let mut row = pixel.clone();
                row.resize(stride, 0xab);
                let mut src = vec![0; offset];
                src.extend_from_slice(&row.repeat(2));
                let mut dst = Vec::with_capacity(12);
                let ptr = dst.as_ptr();
                f32::append(&src[offset..], stride, 16, 2, &mut dst).unwrap();
                f32::append(&row, stride, 16, 1, &mut dst).unwrap();
                assert!(f32::append(&row, stride, 16, 2, &mut dst).is_err());
                assert!(f32::append(&row, stride, 12, 1, &mut dst).is_err());
                assert_eq!(ptr, dst.as_ptr());
                assert_eq!(
                    dst.iter().copied().map(f32::to_bits).collect::<Vec<_>>(),
                    bits.repeat(3)
                );
            }
        }
    }
}
