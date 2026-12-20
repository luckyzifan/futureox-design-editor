//! Cross-backend shader contracts and real-GPU exactness oracle for Wave 2
//! shader optimizations: `sampling.{wgsl,glsl}`, `certified-rational.{wgsl,glsl}`,
//! `byte-tent-prefix-scan.wgsl`, and `byte-tent-prefix-resolve.wgsl`.

const SPIRV_MAGIC: u32 = 0x0723_0203;

fn validate_all_backends(label: &str, source: &str) {
    let module = naga::front::wgsl::parse_str(source)
        .unwrap_or_else(|err| panic!("{label} WGSL parse failed: {err:?}"));
    let info = naga::valid::Validator::new(
        naga::valid::ValidationFlags::all(),
        naga::valid::Capabilities::all(),
    )
    .validate(&module)
    .unwrap_or_else(|err| panic!("{label} WGSL validation failed: {err:?}"));

    let mut msl_opts = naga::back::msl::Options {
        lang_version: (2, 1),
        fake_missing_bindings: true,
        ..Default::default()
    };
    msl_opts.bounds_check_policies = naga::proc::BoundsCheckPolicies::default();
    let (msl, _) = naga::back::msl::write_string(&module, &info, &msl_opts, &Default::default())
        .unwrap_or_else(|err| panic!("{label} -> MSL 2.1 failed: {err:?}"));
    assert!(msl.contains("metal_stdlib"), "{label} missing metal_stdlib");

    let hlsl_opts = naga::back::hlsl::Options {
        shader_model: naga::back::hlsl::ShaderModel::V5_1,
        fake_missing_bindings: true,
        ..Default::default()
    };
    let mut hlsl = String::new();
    let hlsl_pipeline_opts = Default::default();
    let mut writer = naga::back::hlsl::Writer::new(&mut hlsl, &hlsl_opts, &hlsl_pipeline_opts);
    writer
        .write(&module, &info, None)
        .unwrap_or_else(|err| panic!("{label} -> HLSL SM 5.1 failed: {err:?}"));
    assert!(!hlsl.is_empty(), "{label} HLSL output empty");

    let spv_opts = naga::back::spv::Options {
        lang_version: (1, 3),
        ..Default::default()
    };
    let words = naga::back::spv::write_vec(&module, &info, &spv_opts, None)
        .unwrap_or_else(|err| panic!("{label} -> SPIR-V 1.3 failed: {err:?}"));
    assert_eq!(words.first().copied(), Some(SPIRV_MAGIC));
}

#[test]
fn wave2_sampling_certified_and_byte_tent_shaders_compile_and_keep_contracts() {
    let sampling_wgsl = include_str!("../../design-gpu-packet/shaders/sampling.wgsl");
    let sampling_glsl =
        include_str!("../../../../frontend/design-client/src/kernel/gpu/sampling.glsl");
    let certified_wgsl = include_str!("../../design-gpu-packet/shaders/certified-rational.wgsl");
    let certified_glsl =
        include_str!("../../../../frontend/design-client/src/kernel/gpu/certified-rational.glsl");
    let bt_math =
        include_str!("../../../../frontend/design-client/src/kernel/gpu/byte-tent-prefix.wgsl");
    let bt_scan = include_str!(
        "../../../../frontend/design-client/src/kernel/gpu/byte-tent-prefix-scan.wgsl"
    );
    let bt_resolve = include_str!(
        "../../../../frontend/design-client/src/kernel/gpu/byte-tent-prefix-resolve.wgsl"
    );

    // Cross-backend AOT compilation of both byte-tent prefix passes.
    validate_all_backends("byte-tent-prefix-scan", &format!("{bt_math}\n{bt_scan}"));
    validate_all_backends(
        "byte-tent-prefix-resolve",
        &format!("{bt_math}\n{bt_resolve}"),
    );

    // sampling.{wgsl,glsl}: unrolled bsPositiveWeighted & vectorized bsWindowed NaN checks.
    for (label, src) in [
        ("sampling.wgsl", sampling_wgsl),
        ("sampling.glsl", sampling_glsl),
    ] {
        assert!(
            src.contains("bsWeightedLane"),
            "{label} missing bsWeightedLane"
        );
        assert!(
            !src.contains("raw[i]"),
            "{label} reintroduced dynamic raw[i] indexing"
        );
        assert!(
            !src.contains("raw[term]"),
            "{label} reintroduced dynamic raw[term] indexing"
        );
    }

    // certified-rational.{wgsl,glsl}: symmetric (-k, +k) tap pairing shares one Q48 load.
    for (label, src) in [
        ("certified-rational.wgsl", certified_wgsl),
        ("certified-rational.glsl", certified_glsl),
    ] {
        assert!(
            src.contains("point-delta") && src.contains("point+delta"),
            "{label} missing symmetric tap pair"
        );
        assert!(
            !src.contains("u32(abs(tap))"),
            "{label} reintroduced duplicate per-tap Q48 weight load"
        );
    }

    // byte-tent-prefix-scan.wgsl: double-buffered ping-pong scan, no shared carry variables.
    assert!(bt_scan.contains("sumsA") && bt_scan.contains("sumsB"));
    assert!(bt_scan.contains("momentsA") && bt_scan.contains("momentsB"));
    assert!(
        bt_scan.matches("workgroupBarrier()").count() <= 4,
        "byte-tent-prefix-scan should keep at most 4 static barriers (10 dynamic per 256-pixel block)"
    );

    // byte-tent-prefix-resolve.wgsl: shared mid prefix read and loop-free exact btByte.
    assert!(bt_resolve.contains("mid=btPrefix(bandLine,center,length)"));
    assert!(
        !bt_resolve.contains("for(") && !bt_resolve.contains("for ("),
        "byte-tent-prefix-resolve reintroduced binary-search loop in btByte"
    );
}

#[cfg(feature = "hardware-tests")]
fn exact_byte_tent_oracle(alpha: &[u8], center: i32, radius: i32) -> u8 {
    let r = i64::from(radius);
    let len = alpha.len() as i32;
    let at = |idx: i32| -> u128 {
        if idx < 0 || idx >= len {
            0
        } else {
            u128::from(alpha[idx as usize])
        }
    };
    let mut sum: u128 = 0;
    for d in -(r - 1)..=(r - 1) {
        let w = (r - d.abs()) as u128;
        sum += w * at(center + d as i32);
    }
    let numerator = sum * 6 - at(center) * 2 + at(center - radius) + at(center + radius);
    let denominator = 6u128 * (r as u128) * (r as u128);
    let q = numerator / denominator;
    let rem = numerator % denominator;
    let twice = rem * 2;
    let up = twice > denominator || (twice == denominator && (q & 1) == 1);
    (q + u128::from(up)) as u8
}

#[tokio::test]
#[cfg_attr(not(feature = "hardware-tests"), ignore = "requires a real GPU")]
async fn byte_tent_prefix_scan_and_resolve_match_exact_rational_oracle_on_metal() {
    #[cfg(feature = "hardware-tests")]
    {
        use std::sync::mpsc;
        use wgpu::util::DeviceExt;

        let bt_math =
            include_str!("../../../../frontend/design-client/src/kernel/gpu/byte-tent-prefix.wgsl");
        let bt_scan = include_str!(
            "../../../../frontend/design-client/src/kernel/gpu/byte-tent-prefix-scan.wgsl"
        );
        let bt_resolve = include_str!(
            "../../../../frontend/design-client/src/kernel/gpu/byte-tent-prefix-resolve.wgsl"
        );

        let instance = wgpu::Instance::new(wgpu::InstanceDescriptor {
            backends: wgpu::Backends::PRIMARY,
            ..wgpu::InstanceDescriptor::new_without_display_handle()
        });
        let adapter = instance.request_adapter(&Default::default()).await.unwrap();
        let (device, queue) = adapter.request_device(&Default::default()).await.unwrap();

        let scan_mod = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("byte-tent-prefix-scan"),
            source: wgpu::ShaderSource::Wgsl(format!("{bt_math}\n{bt_scan}").into()),
        });
        let resolve_mod = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("byte-tent-prefix-resolve"),
            source: wgpu::ShaderSource::Wgsl(format!("{bt_math}\n{bt_resolve}").into()),
        });

        let scan_pipeline = device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
            label: Some("scan-pipeline"),
            layout: None,
            module: &scan_mod,
            entry_point: Some("scanByteTent"),
            compilation_options: Default::default(),
            cache: None,
        });
        let resolve_pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("resolve-pipeline"),
            layout: None,
            vertex: wgpu::VertexState {
                module: &resolve_mod,
                entry_point: Some("byteTentQuad"),
                compilation_options: Default::default(),
                buffers: &[],
            },
            fragment: Some(wgpu::FragmentState {
                module: &resolve_mod,
                entry_point: Some("resolveByteTent"),
                compilation_options: Default::default(),
                targets: &[Some(wgpu::ColorTargetState {
                    format: wgpu::TextureFormat::Rgba8Unorm,
                    blend: None,
                    write_mask: wgpu::ColorWrites::ALL,
                })],
            }),
            primitive: wgpu::PrimitiveState::default(),
            depth_stencil: None,
            multisample: wgpu::MultisampleState::default(),
            multiview_mask: None,
            cache: None,
        });

        // Exercise small, multi-block (>256), and large-radius (1920, 2048 > u32 numerator) cases
        // including random bytes, all-255 saturation, and exact half-ties (r=1920, 2048).
        for &(radius, length, offset_x, pattern) in &[
            (1u32, 300u32, -2i32, 0u8),
            (3u32, 310u32, -5i32, 0u8),
            (31u32, 600u32, -17i32, 0u8),
            (512u32, 1027u32, -10i32, 0u8),
            (1920u32, 3841u32, 0i32, 1u8),
            (2048u32, 4097u32, 0i32, 2u8),
        ] {
            let mut seed = 0x784a_bcde_u32 ^ radius;
            let mut alpha = vec![0u8; length as usize];
            match pattern {
                0 => {
                    for b in &mut alpha {
                        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                        *b = (seed >> 24) as u8;
                    }
                }
                1 => alpha.fill(255u8),
                _ => {
                    // Exact half-tie at center = radius for base = 128 (matches byte-tent-prefix.test.ts).
                    let r = radius as usize;
                    alpha.fill(128u8);
                    let mut remaining = r * r / 2;
                    for k in (1..r).rev() {
                        let amount = 128usize.min(remaining / k);
                        alpha[k] -= amount as u8;
                        remaining -= amount * k;
                    }
                    assert_eq!(remaining, 0);
                }
            }

            let out_w = length.min(256); // sample representative span (includes center for r<=256 or shifted)
            let sample_offset = if pattern == 2 {
                (radius as i32) - (out_w as i32 / 2)
            } else {
                offset_x
            };
            let src_tex = device.create_texture(&wgpu::TextureDescriptor {
                label: Some("src-alpha"),
                size: wgpu::Extent3d {
                    width: length,
                    height: 1,
                    depth_or_array_layers: 1,
                },
                mip_level_count: 1,
                sample_count: 1,
                dimension: wgpu::TextureDimension::D2,
                format: wgpu::TextureFormat::Rgba8Unorm,
                usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
                view_formats: &[],
            });
            let mut rgba_src = vec![0u8; length as usize * 4];
            for (i, &a) in alpha.iter().enumerate() {
                rgba_src[i * 4 + 3] = a;
            }
            queue.write_texture(
                src_tex.as_image_copy(),
                &rgba_src,
                wgpu::TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(length * 4),
                    rows_per_image: Some(1),
                },
                wgpu::Extent3d {
                    width: length,
                    height: 1,
                    depth_or_array_layers: 1,
                },
            );

            let out_tex = device.create_texture(&wgpu::TextureDescriptor {
                label: Some("out-alpha"),
                size: wgpu::Extent3d {
                    width: out_w,
                    height: 1,
                    depth_or_array_layers: 1,
                },
                mip_level_count: 1,
                sample_count: 1,
                dimension: wgpu::TextureDimension::D2,
                format: wgpu::TextureFormat::Rgba8Unorm,
                usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC,
                view_formats: &[],
            });

            // ByteTentConfig { dims: vec4<u32>(w, h, 0, 0), offsets: vec4<i32>(ox, oy, 0, 0),
            //                  settings: vec4<u32>(radius, axis=1 (horizontal=false? wait: y==0 => horizontal)) }
            // Check byte-tent-prefix-scan.wgsl: `horizontal = config.settings.y == 0u`,
            // `length = select(config.dims.y, config.dims.x, horizontal)`.
            let config_words: [u32; 12] = [
                length,
                1,
                0,
                0,
                sample_offset as u32,
                0,
                0,
                0,
                radius,
                0, // axis=0 -> horizontal
                0, // bandStart=0
                1, // bandLines=1
            ];
            let config_bytes: Vec<u8> = config_words.iter().flat_map(|w| w.to_le_bytes()).collect();
            let config_buf = device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
                label: Some("config"),
                contents: &config_bytes,
                usage: wgpu::BufferUsages::UNIFORM,
            });
            let prefix_buf = device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("prefixes"),
                size: u64::from(length) * 16,
                usage: wgpu::BufferUsages::STORAGE,
                mapped_at_creation: false,
            });
            let src_view = src_tex.create_view(&Default::default());
            let out_view = out_tex.create_view(&Default::default());

            let scan_bg = device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("scan-bg"),
                layout: &scan_pipeline.get_bind_group_layout(0),
                entries: &[
                    wgpu::BindGroupEntry {
                        binding: 0,
                        resource: config_buf.as_entire_binding(),
                    },
                    wgpu::BindGroupEntry {
                        binding: 1,
                        resource: wgpu::BindingResource::TextureView(&src_view),
                    },
                    wgpu::BindGroupEntry {
                        binding: 2,
                        resource: prefix_buf.as_entire_binding(),
                    },
                ],
            });
            let resolve_bg = device.create_bind_group(&wgpu::BindGroupDescriptor {
                label: Some("resolve-bg"),
                layout: &resolve_pipeline.get_bind_group_layout(0),
                entries: &[
                    wgpu::BindGroupEntry {
                        binding: 0,
                        resource: config_buf.as_entire_binding(),
                    },
                    wgpu::BindGroupEntry {
                        binding: 1,
                        resource: wgpu::BindingResource::TextureView(&src_view),
                    },
                    wgpu::BindGroupEntry {
                        binding: 2,
                        resource: prefix_buf.as_entire_binding(),
                    },
                ],
            });

            let padded_bpr = ((out_w * 4 + 255) / 256) * 256;
            let readback = device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("readback"),
                size: u64::from(padded_bpr),
                usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
                mapped_at_creation: false,
            });

            let mut encoder = device.create_command_encoder(&Default::default());
            {
                let mut pass = encoder.begin_compute_pass(&Default::default());
                pass.set_pipeline(&scan_pipeline);
                pass.set_bind_group(0, &scan_bg, &[]);
                pass.dispatch_workgroups(1, 1, 1);
            }
            {
                let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
                    label: Some("resolve-pass"),
                    color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                        view: &out_view,
                        depth_slice: None,
                        resolve_target: None,
                        ops: wgpu::Operations {
                            load: wgpu::LoadOp::Clear(wgpu::Color::TRANSPARENT),
                            store: wgpu::StoreOp::Store,
                        },
                    })],
                    depth_stencil_attachment: None,
                    timestamp_writes: None,
                    occlusion_query_set: None,
                    multiview_mask: None,
                });
                pass.set_pipeline(&resolve_pipeline);
                pass.set_bind_group(0, &resolve_bg, &[]);
                pass.draw(0..3, 0..1);
            }
            encoder.copy_texture_to_buffer(
                out_tex.as_image_copy(),
                wgpu::TexelCopyBufferInfo {
                    buffer: &readback,
                    layout: wgpu::TexelCopyBufferLayout {
                        offset: 0,
                        bytes_per_row: Some(padded_bpr),
                        rows_per_image: Some(1),
                    },
                },
                wgpu::Extent3d {
                    width: out_w,
                    height: 1,
                    depth_or_array_layers: 1,
                },
            );
            queue.submit([encoder.finish()]);
            let (tx, rx) = mpsc::sync_channel(1);
            readback.map_async(wgpu::MapMode::Read, .., move |res| {
                tx.send(res).unwrap();
            });
            device
                .poll(wgpu::PollType::Wait {
                    submission_index: None,
                    timeout: Some(std::time::Duration::from_secs(30)),
                })
                .unwrap();
            rx.recv_timeout(std::time::Duration::from_secs(1))
                .unwrap()
                .unwrap();
            let mapped = readback.get_mapped_range(..).unwrap();
            for x in 0..out_w {
                let got = mapped[x as usize * 4 + 3];
                let center = sample_offset + x as i32;
                let expected = exact_byte_tent_oracle(&alpha, center, radius as i32);
                assert_eq!(
                    got, expected,
                    "radius={radius} pattern={pattern} x={x} center={center}"
                );
            }
            drop(mapped);
            readback.unmap();
        }
    }
}
