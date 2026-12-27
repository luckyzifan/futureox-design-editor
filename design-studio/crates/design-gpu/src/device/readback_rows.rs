//! Copy mapped rows directly into their final host allocation. Typed reads
//! never transfer ownership of a u8 allocation to an f32 allocator.
use futureox_design_kernel::native_accel;

pub(super) trait Channel: Sized {
    type Output;
    const SOURCE_BYTES: usize;
    fn append(
        mapped: &[u8],
        stride: usize,
        row_bytes: usize,
        rows: usize,
        output: &mut Vec<Self::Output>,
    ) -> Result<(), String>;
}

impl Channel for u8 {
    type Output = u8;
    const SOURCE_BYTES: usize = 1;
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
    type Output = f32;
    const SOURCE_BYTES: usize = 4;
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

#[cfg(windows)]
struct Display<const STRAIGHT: bool>;

// Only non-managed displays may discard the linear plane. Convert while the
// band is mapped, so there is no 16-byte/pixel host copy of the full surface.
#[cfg(windows)]
impl<const STRAIGHT: bool> Channel for Display<STRAIGHT> {
    type Output = u8;
    const SOURCE_BYTES: usize = 4;

    fn append(
        mapped: &[u8],
        stride: usize,
        row_bytes: usize,
        rows: usize,
        output: &mut Vec<u8>,
    ) -> Result<(), String> {
        if row_bytes == 0
            || !row_bytes.is_multiple_of(16)
            || row_bytes > stride
            || stride.checked_mul(rows) != Some(mapped.len())
        {
            return Err("Invalid GPU float display layout".into());
        }
        let start = output.len();
        let mut scratch = Vec::new();
        let mut convert = |row: &[u8]| -> Result<(), String> {
            let values = if let Some(values) = native_accel::f32_le_slice(row) {
                values
            } else {
                scratch.clear();
                f32::append(row, row.len(), row.len(), 1, &mut scratch)?;
                &scratch
            };
            if STRAIGHT {
                native_accel::vector_color_simd::append_straight_rgba8(values, output)
                    .ok_or("Non-finite GPU float output or unavailable display buffer")?;
            } else {
                if !native_accel::vector_color_simd::f32_all_finite(values) {
                    return Err("Non-finite GPU float output".into());
                }
                let next = output.len();
                output.resize(next + values.len(), 0);
                native_accel::premul_f32_to_rgba8(values.as_chunks::<4>().0, &mut output[next..]);
            }
            Ok(())
        };
        // Prefer one contiguous conversion. Unaligned input uses a single
        // row of scratch, even if a driver maps a tightly packed band.
        let result = if row_bytes == stride && native_accel::f32_le_slice(mapped).is_some() {
            convert(mapped)
        } else {
            mapped
                .chunks_exact(stride)
                .try_for_each(|row| convert(&row[..row_bytes]))
        };
        if result.is_err() {
            output.truncate(start);
        }
        result
    }
}

#[cfg(windows)]
impl super::Frame<'_> {
    pub(super) fn windows_readback(
        &mut self,
        output: super::Surface,
        region: super::Rect,
        straight: bool,
    ) -> Result<Option<(Vec<u8>, Option<Vec<f32>>)>, String> {
        if self.floating && self.textures[output.id].floating {
            if straight {
                return Ok(Some((
                    self.read_rows::<Display<true>>(output, region)?,
                    None,
                )));
            }
            if let Some(settings) = self.color {
                return managed(self.read_rows::<f32>(output, region)?, settings).map(Some);
            }
            return Ok(Some((
                self.read_rows::<Display<false>>(output, region)?,
                None,
            )));
        }
        if !self.floating
            && straight
            && !self.software_straight_resolved
            && std::env::var("FUTUREOX_WINDOWS_RESIDENT_Q12").as_deref() == Ok("1")
        {
            let resolved = self.resident_q12(output)?;
            return Ok(Some((self.read_surface_rect(resolved, region)?, None)));
        }
        if !self.floating
            && straight
            && !self.software_straight_resolved
            && matches!(
                std::env::var("FUTUREOX_DX12_Q12_PREVIEW").as_deref(),
                Ok("1" | "graphics")
            )
        {
            return Ok(Some((self.dx12_preview(output, region)?, None)));
        }
        #[cfg(all(feature = "cuda-preview", target_arch = "x86_64"))]
        if !self.floating && straight && !self.software_straight_resolved {
            let data = self.read_surface_rect(output, region)?;
            let bytes = self.gpu.residency.preview(data, &self.gpu.ledger)?;
            return Ok(Some((bytes, None)));
        }
        Ok(None)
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
    use super::{Channel, Display};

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
                    for straight in [false, true] {
                        let (direct, linear) = frame
                            .windows_readback(surface, rect, straight)
                            .unwrap()
                            .unwrap();
                        let (reference, _) = super::super::present_bytes(
                            bytes.to_vec(),
                            true,
                            None,
                            false,
                            straight,
                        )
                        .unwrap();
                        assert!(linear.is_none());
                        assert!(direct == reference);
                        if pipelined && width > 1000 {
                            let mut times = [Vec::new(), Vec::new()];
                            for path in [0, 1, 1, 0, 1, 0, 0, 1] {
                                let start = std::time::Instant::now();
                                let result = if path == 0 {
                                    let raw = frame.read_surface_rect(surface, rect).unwrap();
                                    super::super::present_bytes(raw, true, None, false, straight)
                                        .unwrap()
                                } else {
                                    frame
                                        .windows_readback(surface, rect, straight)
                                        .unwrap()
                                        .unwrap()
                                };
                                times[path].push(start.elapsed().as_micros());
                                assert!(result.0 == reference && result.1.is_none());
                            }
                            eprintln!("float-display {api:?} straight={straight} us {times:?}");
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn display_strips_padding_preserves_rounding_and_rejects_partial_bands() {
        for width in [1usize, 2, 7, 8, 9, 63, 64, 65, 257] {
            let rgba: Vec<_> = (0..width * 2)
                .flat_map(|i| {
                    let c = (i as f32 + 0.5) / 255.;
                    [c.next_down(), c, c.next_up(), (i % 23) as f32 / 22.]
                })
                .flat_map(f32::to_le_bytes)
                .collect();
            for offset in 0..4 {
                let n = width * 16;
                for stride in [n, n.next_multiple_of(256)] {
                    let mut rows = vec![0; offset + stride * 2];
                    rows[offset..offset + n].copy_from_slice(&rgba[..n]);
                    rows[offset + stride..offset + stride + n].copy_from_slice(&rgba[n..]);
                    let data = &mut rows[offset..];
                    for straight in [false, true] {
                        let convert = if straight {
                            Display::<true>::append
                        } else {
                            Display::<false>::append
                        };
                        let mut out = Vec::with_capacity(8 * width + 1);
                        out.push(91);
                        let ptr = out.as_ptr();
                        convert(data, stride, n, 2, &mut out).unwrap();
                        let (expected, _) =
                            super::super::present_bytes(rgba.clone(), true, None, false, straight)
                                .unwrap();
                        assert_eq!(&out[1..], expected);
                        assert_eq!(ptr, out.as_ptr());
                        let last = stride + n - 4;
                        let saved: [u8; 4] = data[last..last + 4].try_into().unwrap();
                        data[last..last + 4].copy_from_slice(&f32::INFINITY.to_le_bytes());
                        out.truncate(1);
                        assert!(convert(data, stride, n, 2, &mut out).is_err());
                        assert_eq!(out, [91]);
                        assert!(convert(data, stride, n - 1, 2, &mut out).is_err());
                        data[last..last + 4].copy_from_slice(&saved);
                    }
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
