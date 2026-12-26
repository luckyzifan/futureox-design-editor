use super::*;

#[test]
fn present_bytes_borrows_float_bytes_and_rejects_nonfinite() {
    let values = [0.5_f32, 0.25, 0.0, 1.0, -0.0, 2.0, 0.5, 1.0];
    let bytes: Vec<u8> = values
        .iter()
        .flat_map(|value| value.to_le_bytes())
        .collect();
    let (out, linear) = present_bytes(bytes.clone(), true, None, false, false).unwrap();
    assert!(linear.is_none());
    let mut expected = vec![0_u8; (values.len() / 4) * 4];
    let (pixels, remainder) = values.as_chunks::<4>();
    assert!(remainder.is_empty());
    futureox_design_kernel::native_accel::premul_f32_to_rgba8(pixels, &mut expected);
    assert_eq!(out, expected);
    #[cfg(target_endian = "little")]
    {
        assert_eq!(
            futureox_design_kernel::native_accel::f32_le_slice(&bytes).unwrap(),
            values
        );
        let mut misaligned = vec![0_u8];
        misaligned.extend_from_slice(&bytes);
        assert!(futureox_design_kernel::native_accel::f32_le_slice(&misaligned[1..]).is_none());
        assert!(
            futureox_design_kernel::native_accel::f32_le_slice(&bytes[..bytes.len() - 1]).is_none()
        );
        let pixel = [futureox_design_kernel::blend::Pixel([0.5, 0.25, 0.0, 1.0])];
        let view = futureox_design_kernel::native_accel::pixel_le_bytes(&pixel).unwrap();
        assert_eq!(view, &bytes[..16]);
    }
    let nan = f32::NAN.to_le_bytes();
    let mut invalid = bytes;
    invalid[..4].copy_from_slice(&nan);
    assert!(present_bytes(invalid, true, None, false, false).is_err());
}

#[test]
fn readback_keeps_byte_surface_preview_and_software_rounding_separate() {
    let sample = [36, 72, 108, 136];
    let read = |software, preview| {
        present_bytes(sample.to_vec(), false, None, software, preview)
            .unwrap()
            .0
    };
    assert_eq!(read(false, false), [67, 135, 202, 136]);
    assert_eq!(read(false, true), [68, 135, 203, 136]);
    assert_eq!(read(true, true), [68, 135, 203, 136]);
    assert_eq!(
        read(true, false),
        futureox_design_kernel::software_raster::straight_rgba8(sample)
    );
}

#[test]
fn adapter_rank_prefers_discrete_and_rejects_cpu() {
    assert_eq!(adapter_rank(wgpu::DeviceType::DiscreteGpu), Some(0));
    assert_eq!(adapter_rank(wgpu::DeviceType::IntegratedGpu), Some(1));
    assert_eq!(adapter_rank(wgpu::DeviceType::VirtualGpu), Some(2));
    assert_eq!(adapter_rank(wgpu::DeviceType::Other), Some(3));
    assert_eq!(adapter_rank(wgpu::DeviceType::Cpu), None);
}

#[test]
fn composed_shader_sources_parse_and_validate() {
    use futureox_design_kernel::gpu;
    let dx12 = crate::dx12_shader::sources().unwrap();
    let sources: Vec<(&str, String)> = vec![
        ("dx12-vector", dx12.vector),
        ("dx12-byte", dx12.byte_vector),
        ("dx12-area", dx12.area),
        ("vector", gpu::VECTOR_SHADER.to_owned()),
        ("byte-vector", gpu::BYTE_VECTOR_SHADER.to_owned()),
        ("solid-batch", gpu::SOLID_BATCH_SHADER.to_owned()),
        ("exact-filter", gpu::exact_filter_shader()),
        ("area", gpu::area_shader()),
    ];
    for (name, source) in &sources {
        let module = naga::front::wgsl::parse_str(source)
            .unwrap_or_else(|error| panic!("{name} WGSL parse: {error:?}"));
        naga::valid::Validator::new(
            naga::valid::ValidationFlags::all(),
            naga::valid::Capabilities::all(),
        )
        .validate(&module)
        .unwrap_or_else(|error| panic!("{name} WGSL validation: {error:?}"));
    }
}

#[test]
fn float_paint_modes_are_bounded_exact_command_codes() {
    for mode in 0..=MAX_FLOAT_PAINT_MODE {
        assert_eq!(float_paint_mode(mode as f32), Ok(mode));
    }
    assert_eq!(float_paint_mode(-0.), Ok(0));
    for raw in [-1., 2.5, 99., f32::INFINITY, f32::NEG_INFINITY, f32::NAN] {
        assert!(float_paint_mode(raw).is_err());
    }
}

#[test]
fn diagnostic_switches_default_off_and_accept_explicit_true_tokens() {
    for raw in ["1", "true", "TRUE", " on ", "Yes", "On"] {
        assert!(switch_from_str(raw), "{raw:?} must opt in");
    }
    for raw in [
        "", " ", "0", "false", "off", "no", "2", "enable", "pipeline",
    ] {
        assert!(!switch_from_str(raw), "{raw:?} must keep the default");
    }
    // Unset names are the normal case: the switches are off.
    assert!(!env_switch("FUTUREOX_NO_SUCH_DIAGNOSTIC_SWITCH"));
}

#[test]
fn per_mode_compose_respects_host_backend_and_negative_control() {
    use wgpu::Backend::{Dx12, Metal, Vulkan};
    assert!(!use_per_mode_compose(Metal, false, false, false));
    assert!(!use_per_mode_compose(Vulkan, false, false, false));
    assert!(use_per_mode_compose(Metal, false, true, false));
    assert!(use_per_mode_compose(Vulkan, false, true, false));
    assert!(use_per_mode_compose(Vulkan, true, false, false));
    assert!(!use_per_mode_compose(Vulkan, true, true, true));
    assert!(!use_per_mode_compose(Metal, false, true, true));
    // DX12 cannot use the all-mode shader, even with the negative control.
    assert!(use_per_mode_compose(Dx12, true, false, false));
    assert!(use_per_mode_compose(Dx12, false, false, false));
    assert!(use_per_mode_compose(Dx12, true, true, true));
}

#[test]
fn upload_float_bytes_borrows_little_endian_and_keeps_explicit_fallback_bytes() {
    let values = [
        0.0_f32,
        -0.0,
        f32::from_bits(0x0000_0001), // smallest positive subnormal
        f32::from_bits(0x7fc0_0001), // NaN payload
        1.5,
    ];
    let mut expected = Vec::new();
    extend_floats(&mut expected, &values);
    let reference: Vec<u8> = values.iter().flat_map(|v| v.to_le_bytes()).collect();
    assert_eq!(expected, reference);
    assert_eq!(floats(&values), reference);

    let default = upload_float_bytes(&values);
    #[cfg(target_endian = "little")]
    match &default {
        Cow::Borrowed(bytes) => {
            assert_eq!(bytes.as_ptr(), values.as_ptr().cast::<u8>());
            assert_eq!(*bytes, expected.as_slice());
        }
        Cow::Owned(_) => panic!("little-endian upload must borrow"),
    }
    #[cfg(not(target_endian = "little"))]
    assert!(matches!(&default, Cow::Owned(_)));
    assert_eq!(&*default, expected.as_slice());

    // Force the explicit big-endian conversion path on a little-endian host.
    let converted = upload_float_bytes_for(&values, false);
    assert!(matches!(&converted, Cow::Owned(_)));
    assert_eq!(&*converted, expected.as_slice());
    assert_ne!(converted.as_ptr(), values.as_ptr().cast::<u8>());

    // Edge lengths use the same exact bytes, including empty and odd counts.
    for len in [0usize, 1, 2, 3, 5] {
        let data: Vec<f32> = values.iter().copied().cycle().take(len).collect();
        let bytes = upload_float_bytes(&data);
        let mut expected = Vec::new();
        extend_floats(&mut expected, &data);
        assert_eq!(&*bytes, expected.as_slice());
    }
}

/// Compare the two readers using a real, explicitly initialized texture.
/// Aligned rows in the second case exceed the 32 MiB single-band limit.
#[tokio::test]
#[ignore = "requires a real GPU adapter"]
async fn pipelined_readback_is_byte_identical_to_serial() {
    let mut gpu = NativeGpu::new(wgpu::Backends::PRIMARY).await.unwrap();
    for (width, height, multi_band) in [(97u32, 73u32, false), (2049, 4094, true)] {
        let rect = Rect::new(0, 0, width, height);
        let stride = width * 4;
        let source: Vec<u8> = (0..stride * height)
            .map(|index| (index % 251) as u8)
            .collect();
        let padded = stride.div_ceil(wgpu::COPY_BYTES_PER_ROW_ALIGNMENT)
            * wgpu::COPY_BYTES_PER_ROW_ALIGNMENT;
        assert_eq!(
            u64::from(padded) * u64::from(height) > MAX_READBACK_STAGING_BYTES,
            multi_band
        );
        for pipelined in [false, true] {
            gpu.pipelined_readback = pipelined;
            let mut frame = Frame::new(&mut gpu, &[], None, false, false);
            let surface = frame.acquire(rect).unwrap();
            frame.gpu.queue.write_texture(
                wgpu::TexelCopyTextureInfo {
                    texture: &frame.textures[surface.id].texture,
                    mip_level: 0,
                    origin: wgpu::Origin3d::ZERO,
                    aspect: wgpu::TextureAspect::All,
                },
                &source,
                wgpu::TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(stride),
                    rows_per_image: Some(height),
                },
                wgpu::Extent3d {
                    width,
                    height,
                    depth_or_array_layers: 1,
                },
            );
            let actual = frame.read_surface_rect(surface, rect).unwrap();
            assert!(
                actual == source,
                "{width}x{height} byte mismatch (pipelined={pipelined})"
            );
        }
    }
}

#[test]
fn readback_plan_pads_rows_and_keeps_offsets_copy_aligned() {
    let rects = [
        Rect::new(0, 0, 512, 4),
        Rect::new(0, 0, 100, 3),
        Rect::new(0, 0, 512, 2),
    ];
    let (bytes, slots) = readback_plan(&rects, 4).unwrap();
    assert_eq!(slots[0].stride, 2048, "a 512-pixel RGBA row is aligned");
    assert_eq!(slots[1].stride, 512, "a 100-pixel RGBA row is padded");
    assert_eq!(slots[0].offset, 0);
    assert_eq!(slots[1].offset, 2048 * 4);
    assert_eq!(slots[2].offset, 2048 * 4 + 512 * 3);
    assert_eq!(bytes, 2048 * 4 + 512 * 3 + 2048 * 2);
    assert!(slots.iter().all(|slot| slot.offset % 4 == 0));
    assert!(slots.iter().all(|slot| slot.stride as u64 % 256 == 0));
    assert_eq!(
        readback_plan(&[], 4).err().as_deref(),
        Some("GPU readback batch without rectangles")
    );
    assert_eq!(
        readback_plan(&[Rect::new(0, 0, 0, 4)], 4).err().as_deref(),
        Some("GPU readback batch with an empty rectangle")
    );
}

#[test]
fn split_mapped_rects_unpads_exactly_like_a_row_loop() {
    let rects = [
        Rect::new(0, 0, 512, 3),
        Rect::new(0, 0, 100, 2),
        Rect::new(0, 0, 4, 1),
    ];
    let (bytes, slots) = readback_plan(&rects, 4).unwrap();
    // Fill the staging range with a position-dependent pattern; padding
    // bytes hold values the split must drop.
    let mut mapped = vec![0u8; bytes as usize];
    for (index, byte) in mapped.iter_mut().enumerate() {
        *byte = (index % 251) as u8;
    }
    let split = split_mapped_rects(&mapped, &slots).unwrap();
    for (slot, out) in slots.iter().zip(&split) {
        let row = slot.width as usize * 4;
        let mut expected = Vec::new();
        for line in mapped[slot.offset as usize..]
            .chunks_exact(slot.stride as usize)
            .take(slot.height as usize)
        {
            expected.extend_from_slice(&line[..row]);
        }
        assert_eq!(out, &expected);
        assert_eq!(out.len(), row * slot.height as usize);
    }
    assert!(split_mapped_rects(&mapped[..bytes as usize - 1], &slots).is_err());
}

#[test]
fn single_slot_unpad_matches_split_and_rejects_bad_ranges() {
    let rects = [Rect::new(0, 0, 100, 2), Rect::new(0, 0, 512, 1)];
    let (bytes, slots) = readback_plan(&rects, 4).unwrap();
    let mut mapped = vec![0u8; bytes as usize];
    for (index, byte) in mapped.iter_mut().enumerate() {
        *byte = (index % 249) as u8;
    }
    let split = split_mapped_rects(&mapped, &slots).unwrap();
    for (slot, expected) in slots.iter().zip(&split) {
        assert_eq!(&unpad_readback_slot(&mapped, slot).unwrap(), expected);
    }
    let mut bad = slots[0];
    bad.offset = bytes;
    assert_eq!(
        unpad_readback_slot(&mapped, &bad).err().as_deref(),
        Some("GPU readback range outside the mapping")
    );
    bad.offset = u64::MAX;
    assert_eq!(
        unpad_readback_slot(&mapped, &bad).err().as_deref(),
        Some("GPU readback range overflow")
    );
}

#[test]
fn unpad_readback_rows_copies_an_aligned_tile_once() {
    // A 512-pixel RGBA tile needs no padding: the copy returns the very
    // same bytes, and the row loop would have produced that too.
    let aligned: Vec<u8> = (0..2048 * 3).map(|index| (index % 253) as u8).collect();
    let single = unpad_readback_rows(&aligned, 2048, 2048).unwrap();
    assert_eq!(single, aligned);

    // A 100-pixel RGBA tile keeps the per-row fallback and drops padding.
    let mut padded = vec![0xEEu8; 512 * 2];
    for row in 0..2 {
        for column in 0..400 {
            padded[row * 512 + column] = (row * 7 + column) as u8;
        }
    }
    let looped = unpad_readback_rows(&padded, 400, 512).unwrap();
    let mut expected = Vec::new();
    for line in padded.chunks_exact(512) {
        expected.extend_from_slice(&line[..400]);
    }
    assert_eq!(looped, expected);
    assert_eq!(&looped[400..], &padded[512..912]);
    assert!(unpad_readback_rows(&padded, 400, 300).is_err());
}

#[test]
fn resident_uploads_skip_an_unchanged_prefix_and_suffix() {
    let gpu = [1u8, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
    assert_eq!(resident_upload_span(&gpu, &gpu), None);
    assert_eq!(resident_upload_span(&gpu, &gpu[..8]), None);
    let mut moved = gpu;
    moved[4] = 40;
    moved[5] = 41;
    assert_eq!(resident_upload_span(&gpu, &moved), Some((4, 8)));
    let mut longer = gpu.to_vec();
    longer.extend_from_slice(&[13, 14, 15, 16]);
    assert_eq!(resident_upload_span(&gpu, &longer), Some((12, 16)));
    let mut head = gpu;
    head[0] = 9;
    assert_eq!(resident_upload_span(&gpu, &head), Some((0, 4)));
}

#[test]
fn issue_2028_adapter_preference_limits_and_surface_budget_align_with_renderer() {
    assert_eq!(parse_gpu_preference(None), Ok(GpuPreference::Auto));
    assert_eq!(parse_gpu_preference(Some("auto")), Ok(GpuPreference::Auto));
    assert_eq!(
        parse_gpu_preference(Some("discrete")),
        Ok(GpuPreference::Discrete)
    );
    assert_eq!(
        parse_gpu_preference(Some("integrated")),
        Ok(GpuPreference::Integrated)
    );
    assert!(parse_gpu_preference(Some("high-performance")).is_err());

    assert_eq!(
        adapter_rank_for(wgpu::DeviceType::IntegratedGpu, GpuPreference::Integrated),
        Some(0)
    );
    assert_eq!(
        adapter_rank_for(wgpu::DeviceType::DiscreteGpu, GpuPreference::Integrated),
        Some(1)
    );
    assert_eq!(
        adapter_rank_for(wgpu::DeviceType::Cpu, GpuPreference::Integrated),
        None
    );
    assert_eq!(
        power_preference_for(GpuPreference::Integrated),
        wgpu::PowerPreference::LowPower
    );
    assert_eq!(
        power_preference_for(GpuPreference::Discrete),
        wgpu::PowerPreference::HighPerformance
    );

    let mut high = wgpu::Limits::default();
    high.max_texture_dimension_2d = 32_768;
    high.max_buffer_size = 2 * 1024 * 1024 * 1024;
    high.max_storage_buffer_binding_size = 1024 * 1024 * 1024;
    high.max_color_attachment_bytes_per_sample = 128;
    let requested = native_required_limits(&high);
    assert_eq!(
        requested.max_texture_dimension_2d,
        high.max_texture_dimension_2d
    );
    assert_eq!(requested.max_buffer_size, high.max_buffer_size);
    assert_eq!(
        requested.max_storage_buffer_binding_size,
        high.max_storage_buffer_binding_size
    );
    assert_eq!(
        requested.max_color_attachment_bytes_per_sample,
        high.max_color_attachment_bytes_per_sample
    );

    let base = wgpu::Limits::default();
    assert_eq!(
        native_required_limits(&base).max_texture_dimension_2d,
        base.max_texture_dimension_2d
    );

    let memory = futureox_design_kernel::capacity::memory_budget_bytes();
    let default_surface = (memory / 2).clamp(256 * 1024 * 1024, 2 * 1024 * 1024 * 1024);
    let ceiling = (memory / 2).clamp(512 * 1024 * 1024, 4 * 1024 * 1024 * 1024);
    assert_eq!(native_surface_budget_bytes(None), Ok(default_surface));
    assert_eq!(native_surface_budget_bytes(Some("auto")), Ok(default_surface));
    assert_eq!(native_surface_budget_bytes(Some("384")), Ok((384 * 1024 * 1024).min(ceiling)));
    assert_eq!(native_surface_budget_bytes(Some("512")), Ok((512 * 1024 * 1024).min(ceiling)));
    assert_eq!(native_surface_budget_bytes(Some("2048")), Ok((2048 * 1024 * 1024).min(ceiling)));
    assert!(native_surface_budget_bytes(Some("128")).is_err());
    assert!(native_surface_budget_bytes(Some("0512")).is_err());
    assert_eq!(native_surface_budget_bytes(Some("256")), Ok(256 * MIB));
    assert_eq!(native_surface_budget_bytes(Some("4096")), Ok(ceiling));
    for value in ["255", "4097", "8192", "+512", "512 ", ""] {
        assert!(native_surface_budget_bytes(Some(value)).is_err());
    }
}

#[test]
fn issue_2026_compile_budget_and_pipeline_cache_key_are_deterministic_and_bounded() {
    assert_eq!(parse_compile_budget(None), Ok(None));
    assert_eq!(parse_compile_budget(Some("auto")), Ok(None));
    assert_eq!(parse_compile_budget(Some("0")), Ok(None));
    assert_eq!(
        parse_compile_budget(Some("30000")),
        Ok(Some(Duration::from_millis(30_000)))
    );
    assert!(parse_compile_budget(Some("500")).is_err());
    assert!(parse_compile_budget(Some("abc")).is_err());

    let a = pipeline_cache_filename(
        0x10de,
        0x2482,
        wgpu::Backend::Dx12,
        "dx12",
        "1.0",
        Some("fxc"),
        &["shader-v1"],
    );
    let b = pipeline_cache_filename(
        0x10de,
        0x2482,
        wgpu::Backend::Dx12,
        "dx12",
        "1.0",
        Some("fxc"),
        &["shader-v1"],
    );
    let c = pipeline_cache_filename(
        0x10de,
        0x2482,
        wgpu::Backend::Dx12,
        "dx12",
        "1.0",
        Some("fxc"),
        &["shader-v2"],
    );
    let d = pipeline_cache_filename(
        0x10de,
        0x2482,
        wgpu::Backend::Dx12,
        "dx12",
        "1.0",
        Some("dxc"),
        &["shader-v1"],
    );
    assert_eq!(a, b);
    assert_ne!(a, c);
    assert_ne!(a, d);
    assert!(a.starts_with("pipeline-cache-") && a.ends_with(".json"));
}

#[test]
fn issue_2030_portable_atan2_rn_matches_f64_oracle_within_binary32_tolerance() {
    // Mirror the WGSL atan2RN algorithm in f32 (IEEE round-to-nearest-even)
    // and verify accuracy across 10,000 angles and all axis/octant boundaries.
    fn atan2_rn_f32(y: f32, x: f32) -> f32 {
        let ax = x.abs();
        let ay = y.abs();
        if ax == 0.0 && ay == 0.0 {
            return 0.0;
        }
        let swap = ay > ax;
        let z = if swap { ax / ay } else { ay / ax };
        let (u, base) = if z > 0.41421357_f32 {
            ((z - 1.0_f32) / (z + 1.0_f32), std::f32::consts::FRAC_PI_4)
        } else {
            (z, 0.0_f32)
        };
        let u2 = u * u;
        let mut p = -0.06666667_f32;
        p = p * u2 + 0.07692308_f32;
        p = p * u2 - 0.09090909_f32;
        p = p * u2 + 0.11111111_f32;
        p = p * u2 - 0.14285715_f32;
        p = p * u2 + 0.2_f32;
        p = p * u2 - 0.33333334_f32;
        let poly = u + (u * u2) * p;
        let mut a = base + poly;
        if swap {
            a = std::f32::consts::FRAC_PI_2 - a;
        }
        if x < 0.0 {
            a = std::f32::consts::PI - a;
        }
        if y < 0.0 {
            a = -a;
        }
        a
    }
    let mut max_err = 0.0_f64;
    for i in 0..10_000 {
        let theta = -std::f64::consts::PI + (i as f64 / 10_000.0) * std::f64::consts::TAU;
        let x = theta.cos() as f32;
        let y = theta.sin() as f32;
        let got = f64::from(atan2_rn_f32(y, x));
        let expected = f64::from(y).atan2(f64::from(x));
        let err = (got - expected).abs();
        if err > max_err {
            max_err = err;
        }
    }
    // Must beat D3D12 hardware atan2 (~1e-5) by orders of magnitude: <= 1e-6 rad.
    assert!(
        max_err <= 1e-6,
        "portable atan2RN max error {max_err:e} exceeds 1e-6 rad"
    );
    // Exact axes & diagonals
    assert_eq!(atan2_rn_f32(0.0, 0.0), 0.0);
    assert_eq!(atan2_rn_f32(0.0, 1.0), 0.0);
    assert!((atan2_rn_f32(1.0, 1.0) - std::f32::consts::FRAC_PI_4).abs() <= 1e-7);
    assert!((atan2_rn_f32(1.0, 0.0) - std::f32::consts::FRAC_PI_2).abs() <= 1e-7);
    assert!((atan2_rn_f32(-1.0, 0.0) + std::f32::consts::FRAC_PI_2).abs() <= 1e-7);
    assert!((atan2_rn_f32(0.0, -1.0) - std::f32::consts::PI).abs() <= 1e-7);
    // Also ensure WGSL no longer calls hardware atan2(...) in gradientT or box sqrt(...) in progressive blur.
    let wgsl = futureox_design_kernel::gpu::VECTOR_SHADER;
    assert!(wgsl.contains("fn atan2RN("));
    assert!(!wgsl.contains("atan2(uv.y"));
    assert!(!wgsl.contains("sqrt(12.*variance+1.)"));
}

#[test]
fn paged_curve_diff_skips_clean_pages_coalesces_adjacent_and_preserves_signed_zero() {
    let len = 8 * NativeGpu::CURVE_PAGE_WORDS;
    let base: Vec<f32> = (0..len).map(|i| (i as f32) * 0.25 + 1.0).collect();
    let mut resident: Vec<u32> = base.iter().map(|v| v.to_bits()).collect();

    // Identical buffer -> zero dirty spans.
    assert!(
        NativeGpu::diff_curve_word_pages(&resident, &base, NativeGpu::CURVE_PAGE_WORDS).is_empty()
    );

    // Two distant words (page 0 and page 7) -> two 1-word spans, skipping 6 clean pages.
    let mut edited = base.clone();
    edited[12] = -0.0;
    resident[12] = 0.0_f32.to_bits();
    edited[len - 5] = 999.5;
    let spans = NativeGpu::diff_curve_word_pages(&resident, &edited, NativeGpu::CURVE_PAGE_WORDS);
    assert_eq!(spans, vec![(12, 13), (len - 5, len - 4)]);
    for (start, end) in spans {
        for (slot, word) in resident[start..end].iter_mut().zip(&edited[start..end]) {
            *slot = word.to_bits();
        }
    }
    let expected_bits: Vec<u32> = edited.iter().map(|v| v.to_bits()).collect();
    assert_eq!(resident, expected_bits);

    // Adjacent dirty pages (page 2 and page 3) coalesce into one trimmed span.
    edited[2 * NativeGpu::CURVE_PAGE_WORDS + 100] = 42.0;
    edited[3 * NativeGpu::CURVE_PAGE_WORDS + 20] = -42.0;
    let coalesced =
        NativeGpu::diff_curve_word_pages(&resident, &edited, NativeGpu::CURVE_PAGE_WORDS);
    assert_eq!(
        coalesced,
        vec![(
            2 * NativeGpu::CURVE_PAGE_WORDS + 100,
            3 * NativeGpu::CURVE_PAGE_WORDS + 21
        )]
    );

    // Multi-page growth beyond resident.len() (r_start >= resident.len()) emits exact tail span.
    let mut grown: Vec<f32> = resident.iter().map(|&b| f32::from_bits(b)).collect();
    let old_len = grown.len();
    grown.extend((0..2500).map(|i| i as f32 + 0.5));
    assert_eq!(
        NativeGpu::diff_curve_word_pages(&resident, &grown, NativeGpu::CURVE_PAGE_WORDS),
        vec![(old_len, grown.len())]
    );
}

#[test]
fn present_bytes_straight_float_path_is_exact_and_rejects_nonfinite() {
    let values = [
        0.0_f32,
        -0.0,
        0.5,
        0.499_999_97,
        1.0,
        1.0 + f32::EPSILON,
        -0.25,
        2.0,
        1.5,
        0.25,
        0.75,
        0.999_999_94,
    ];
    let bytes: Vec<u8> = values.iter().flat_map(|v| v.to_le_bytes()).collect();
    let (out, linear) = present_bytes(bytes.clone(), true, None, false, true).unwrap();
    assert!(linear.is_none());
    assert_eq!(
        out,
        futureox_design_kernel::native_accel::vector_color_simd::f32_straight_rgba8(&values)
            .unwrap()
    );
    let mut invalid = bytes;
    invalid[4..8].copy_from_slice(&f32::INFINITY.to_le_bytes());
    assert!(present_bytes(invalid, true, None, false, true).is_err());
}
