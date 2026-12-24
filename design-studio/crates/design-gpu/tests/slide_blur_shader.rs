//! Host-side proof for the slide-blur shader's exact box-mean division and
//! source-shape checks that keep the WGSL helper on every box-mean path.

const SLIDE_BLUR: &str = include_str!("../../design-gpu-packet/shaders/slide-blur.wgsl");

fn exact_box_mean_host(sum: u32, denom: u32, inv: f32) -> u32 {
    if denom > 1025 {
        return (sum + denom / 2) / denom;
    }
    (sum as f32 * inv).round_ties_even() as u32
}

#[test]
fn sliding_box_shader_parses() {
    naga::front::wgsl::parse_str(SLIDE_BLUR).expect("slide-blur.wgsl");
}

#[test]
fn exact_box_mean_matches_all_byte_sums_even_with_reciprocal_error() {
    // WGSL permits 2.5 ULP for division. Bracket the correctly rounded
    // reciprocal by three representable steps in either direction. The
    // product and nearest-integer rounding are monotonic on this domain.
    for d in (1_u32..=1025).step_by(2) {
        let inv = 1.0 / d as f32;
        for bits in [inv.to_bits() - 3, inv.to_bits(), inv.to_bits() + 3] {
            let reciprocal = f32::from_bits(bits);
            for sum in 0..=255 * d {
                assert_eq!(
                    exact_box_mean_host(sum, d, reciprocal),
                    (sum + d / 2) / d,
                    "window={d} sum={sum} reciprocal={reciprocal}"
                );
            }
        }
    }
    // Confirm that a future wider box cannot accidentally take this shortcut.
    for sum in 0..=255 * 1027 {
        assert_eq!(exact_box_mean_host(sum, 1027, 0.0), (sum + 513) / 1027);
    }
}

fn wgsl_function_body<'a>(source: &'a str, marker: &str) -> &'a str {
    let start = source
        .find(marker)
        .unwrap_or_else(|| panic!("missing {marker}"));
    let open = start + source[start..].find('{').expect("function body");
    let mut depth = 0_usize;
    for (offset, byte) in source.as_bytes()[open..].iter().enumerate() {
        match byte {
            b'{' => depth += 1,
            b'}' => {
                depth -= 1;
                if depth == 0 {
                    return &source[start..=open + offset];
                }
            }
            _ => {}
        }
    }
    panic!("unterminated {marker}");
}

#[test]
fn slide_blur_routes_all_box_means_through_the_exact_reciprocal_helper() {
    assert!(
        SLIDE_BLUR.contains("fn exact_box_mean(sum: vec4<u32>, denom: u32, inv: f32) -> vec4<u32>")
    );
    assert!(!SLIDE_BLUR.contains("denom_vec"));
    assert!(!SLIDE_BLUR.contains("window / 2u"));
    assert!(!SLIDE_BLUR.contains("/ vec4<u32>(window)"));

    let helper = wgsl_function_body(SLIDE_BLUR, "fn exact_box_mean(");
    assert!(helper.contains("round(vec4<f32>(sum) * inv)"));
    assert!(helper.contains("if (denom > 1025u)"));
    assert!(helper.contains("(sum + vec4<u32>(denom / 2u)) / vec4<u32>(denom)"));

    let slide = wgsl_function_body(SLIDE_BLUR, "fn slideBox(");
    assert!(slide.contains("let inv = 1.0 / f32(denom);"));
    assert!(slide.contains("exact_box_mean(sum, denom, inv)"));

    let store = wgsl_function_body(SLIDE_BLUR, "fn store_tile_mean(");
    assert!(store.contains("let mean = exact_box_mean(rgba, window, inv);"));

    for marker in [
        "fn slideBoxTiled(",
        "fn slideBoxTiledBlocks(",
        "fn slideBoxTiledPrefix(",
    ] {
        let body = wgsl_function_body(SLIDE_BLUR, marker);
        assert!(body.contains("let inv = 1.0 / f32(window);"), "{marker}");
        assert!(
            body.contains("store_tile_mean(vec2<u32>(gx, gy), sum, window, inv)"),
            "{marker}"
        );
    }
}

#[test]
fn slide_blur_tiled_workgroup_memory_stays_within_one_8kib_array() {
    assert!(SLIDE_BLUR.contains("const TILED_STRIDE: u32 = 128u;"));
    assert!(SLIDE_BLUR.contains("const TILED_BLOCK_STRIDE: u32 = 9u;"));
    assert!(SLIDE_BLUR.contains("var<workgroup> shared_rgba8: array<u32, 2048>;"));
    assert!(SLIDE_BLUR.contains("var<workgroup> shared_block_sums: array<vec2<u32>, 144>;"));
    let loader = wgsl_function_body(SLIDE_BLUR, "fn loadSlideTile(");
    assert!(!loader.contains("/ apron_len"));
    assert!(!loader.contains("% apron_len"));
    assert!(!loader.contains("total_samples"));
    assert!(
        loader.contains("for (var tap_slot = lx; tap_slot < apron_len; tap_slot = tap_slot + 16u)")
    );
    assert!(loader.contains("shared_rgba8[tiled_index(line_slot, tap_slot)] = packed;"));
    let blocks = wgsl_function_body(SLIDE_BLUR, "fn slideBoxTiledBlocks(");
    assert!(blocks.contains("tiled_index(block_line, block_start + k)"));
    assert!(blocks.contains("shared_block_sums[block_line * TILED_BLOCK_STRIDE + block_index]"));
    assert!(blocks.contains("shared_block_sums[my_line_slot * TILED_BLOCK_STRIDE + b]"));
}

#[test]
fn slide_blur_tiled_swizzle_is_bijective_and_bank_conflict_free() {
    assert!(SLIDE_BLUR.contains(
        "return line_slot * TILED_STRIDE + (var_offset ^ ((line_slot & 0xeu) | ((line_slot & 1u) << 4u)));"
    ));
    let tiled_index = |line: u32, offset: u32| -> u32 {
        line * 128 + (offset ^ ((line & 0xe) | ((line & 1) << 4)))
    };
    for line in 0..16u32 {
        let mut seen = [false; 128];
        for offset in 0..128u32 {
            let index = tiled_index(line, offset) as usize;
            assert_eq!(index / 128, line as usize);
            assert!(
                !seen[index % 128],
                "duplicate slot for line {line} offset {offset}"
            );
            seen[index % 128] = true;
        }
    }
    for horizontal in [false, true] {
        for k in 0..113u32 {
            let mut banks = [0u8; 32];
            for ly in 0..2u32 {
                for lx in 0..16u32 {
                    let line = if horizontal { ly } else { lx };
                    let base = if horizontal { lx } else { ly };
                    banks[(tiled_index(line, base + k) % 32) as usize] += 1;
                }
            }
            assert!(
                banks.iter().all(|&count| count == 1),
                "shared bank conflict horizontal={horizontal} k={k}: {banks:?}"
            );
        }
    }
    for block in 0..8u32 {
        let mut banks = [0u8; 32];
        for line in 0..16u32 {
            let word = (line * 9 + block) * 2;
            banks[(word % 32) as usize] += 1;
            banks[((word + 1) % 32) as usize] += 1;
        }
        assert!(
            banks.iter().all(|&count| count == 1),
            "block-sum bank conflict {block}: {banks:?}"
        );
    }
}

#[tokio::test]
#[cfg_attr(not(feature = "hardware-tests"), ignore = "requires a real GPU")]
async fn slide_blur_tiled_and_blocks_match_slide_box_and_oracle_on_metal() {
    #[cfg(feature = "hardware-tests")]
    {
        use std::{sync::mpsc, time::Duration};
        use wgpu::util::DeviceExt;

        struct Case {
            out_w: u32,
            out_h: u32,
            out_ox: f32,
            out_oy: f32,
            src_w: u32,
            src_h: u32,
            src_ox: f32,
            src_oy: f32,
        }
        let cases = [
            Case {
                out_w: 1,
                out_h: 1,
                out_ox: 0.0,
                out_oy: 0.0,
                src_w: 1,
                src_h: 1,
                src_ox: 0.0,
                src_oy: 0.0,
            },
            Case {
                out_w: 5,
                out_h: 3,
                out_ox: 0.25,
                out_oy: -0.5,
                src_w: 5,
                src_h: 3,
                src_ox: 0.5,
                src_oy: 0.25,
            },
            Case {
                out_w: 17,
                out_h: 19,
                out_ox: 2.0,
                out_oy: -1.0,
                src_w: 17,
                src_h: 19,
                src_ox: 0.0,
                src_oy: 0.0,
            },
            Case {
                out_w: 37,
                out_h: 33,
                out_ox: -4.0,
                out_oy: -3.0,
                src_w: 34,
                src_h: 31,
                src_ox: -2.0,
                src_oy: 1.0,
            },
            Case {
                out_w: 64,
                out_h: 48,
                out_ox: 0.0,
                out_oy: 0.0,
                src_w: 64,
                src_h: 48,
                src_ox: 0.0,
                src_oy: 0.0,
            },
        ];
        let instance = wgpu::Instance::new(wgpu::InstanceDescriptor {
            backends: wgpu::Backends::PRIMARY,
            ..wgpu::InstanceDescriptor::new_without_display_handle()
        });
        let adapter = instance.request_adapter(&Default::default()).await.unwrap();
        eprintln!("Slide blur adapter: {:?}", adapter.get_info());
        let (device, queue) = adapter.request_device(&Default::default()).await.unwrap();
        let module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("slide-blur"),
            source: wgpu::ShaderSource::Wgsl(SLIDE_BLUR.into()),
        });
        let make_pipeline = |entry: &str| {
            device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
                label: Some(entry),
                layout: None,
                module: &module,
                entry_point: Some(entry),
                compilation_options: Default::default(),
                cache: None,
            })
        };
        let p_scan = make_pipeline("slideBox");
        let p_tiled = make_pipeline("slideBoxTiled");
        let p_blocks = make_pipeline("slideBoxTiledBlocks");
        let p_prefix = make_pipeline("slideBoxTiledPrefix");

        let read_texture = |tex: &wgpu::Texture, w: u32, h: u32| -> Vec<u8> {
            let bpr = (w * 4).div_ceil(256) * 256;
            let buf = device.create_buffer(&wgpu::BufferDescriptor {
                label: Some("slide-blur-readback"),
                size: u64::from(bpr) * u64::from(h),
                usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
                mapped_at_creation: false,
            });
            let mut enc = device.create_command_encoder(&Default::default());
            enc.copy_texture_to_buffer(
                tex.as_image_copy(),
                wgpu::TexelCopyBufferInfo {
                    buffer: &buf,
                    layout: wgpu::TexelCopyBufferLayout {
                        offset: 0,
                        bytes_per_row: Some(bpr),
                        rows_per_image: Some(h),
                    },
                },
                wgpu::Extent3d {
                    width: w,
                    height: h,
                    depth_or_array_layers: 1,
                },
            );
            queue.submit([enc.finish()]);
            let (tx, rx) = mpsc::sync_channel(1);
            buf.map_async(wgpu::MapMode::Read, .., move |res| {
                tx.send(res).unwrap();
            });
            device
                .poll(wgpu::PollType::Wait {
                    submission_index: None,
                    timeout: Some(Duration::from_secs(30)),
                })
                .unwrap();
            rx.recv_timeout(Duration::from_secs(5)).unwrap().unwrap();
            let mapped = buf.get_mapped_range(..).unwrap();
            let mut dense = Vec::with_capacity((w * h * 4) as usize);
            for y in 0..h {
                let row = y as usize * bpr as usize;
                dense.extend_from_slice(&mapped[row..row + w as usize * 4]);
            }
            drop(mapped);
            buf.unmap();
            dense
        };
        let oracle = |src: &[u8],
                      case: &Case,
                      radius: i32,
                      vertical: bool,
                      clamp_edges: bool|
         -> Vec<u8> {
            let denom = (radius * 2 + 1) as u32;
            let clamp_lo = [case.src_ox + 0.5, case.src_oy + 0.5];
            let clamp_hi = [
                case.src_ox + case.src_w as f32 - 0.5,
                case.src_oy + case.src_h as f32 - 0.5,
            ];
            let mut out = vec![0_u8; (case.out_w * case.out_h * 4) as usize];
            for gy in 0..case.out_h {
                for gx in 0..case.out_w {
                    let mut sum = [0_u32; 4];
                    for r in -radius..=radius {
                        let mut px =
                            case.out_ox + gx as f32 + 0.5 + if vertical { 0.0 } else { r as f32 };
                        let mut py =
                            case.out_oy + gy as f32 + 0.5 + if vertical { r as f32 } else { 0.0 };
                        if clamp_edges {
                            px = px.clamp(clamp_lo[0], clamp_hi[0]);
                            py = py.clamp(clamp_lo[1], clamp_hi[1]);
                        }
                        let tx = (px - case.src_ox).floor() as i32;
                        let ty = (py - case.src_oy).floor() as i32;
                        if tx >= 0 && tx < case.src_w as i32 && ty >= 0 && ty < case.src_h as i32 {
                            let at = ((ty as u32 * case.src_w + tx as u32) * 4) as usize;
                            for c in 0..4 {
                                sum[c] += u32::from(src[at + c]);
                            }
                        }
                    }
                    let at = ((gy * case.out_w + gx) * 4) as usize;
                    for c in 0..4 {
                        out[at + c] = ((sum[c] + denom / 2) / denom) as u8;
                    }
                }
            }
            out
        };

        for (ci, case) in cases.iter().enumerate() {
            let mut src = vec![0_u8; (case.src_w * case.src_h * 4) as usize];
            let mut state = 0x9e37_79b9_u32 ^ (ci as u32 * 0x45d9_f3b);
            for (i, b) in src.iter_mut().enumerate() {
                state ^= state << 13;
                state ^= state >> 17;
                state ^= state << 5;
                *b = if i % 23 == 0 {
                    255
                } else if i % 31 == 0 {
                    0
                } else {
                    (state >> 24) as u8
                };
            }
            let src_tex = device.create_texture(&wgpu::TextureDescriptor {
                label: Some("slide-blur-src"),
                size: wgpu::Extent3d {
                    width: case.src_w,
                    height: case.src_h,
                    depth_or_array_layers: 1,
                },
                mip_level_count: 1,
                sample_count: 1,
                dimension: wgpu::TextureDimension::D2,
                format: wgpu::TextureFormat::Rgba8Unorm,
                usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
                view_formats: &[],
            });
            queue.write_texture(
                src_tex.as_image_copy(),
                &src,
                wgpu::TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(case.src_w * 4),
                    rows_per_image: Some(case.src_h),
                },
                wgpu::Extent3d {
                    width: case.src_w,
                    height: case.src_h,
                    depth_or_array_layers: 1,
                },
            );
            let src_view = src_tex.create_view(&Default::default());
            let out_tex = device.create_texture(&wgpu::TextureDescriptor {
                label: Some("slide-blur-out"),
                size: wgpu::Extent3d {
                    width: case.out_w,
                    height: case.out_h,
                    depth_or_array_layers: 1,
                },
                mip_level_count: 1,
                sample_count: 1,
                dimension: wgpu::TextureDimension::D2,
                format: wgpu::TextureFormat::Rgba8Unorm,
                usage: wgpu::TextureUsages::STORAGE_BINDING | wgpu::TextureUsages::COPY_SRC,
                view_formats: &[],
            });
            let out_view = out_tex.create_view(&Default::default());
            for radius in [1_i32, 8, 23, 24, 56, 57] {
                for vertical in [false, true] {
                    for clamp_edges in [false, true] {
                        let mut p = [0.0_f32; 256];
                        p[0..4].copy_from_slice(&[
                            case.out_ox,
                            case.out_oy,
                            case.out_w as f32,
                            case.out_h as f32,
                        ]);
                        p[4..8].copy_from_slice(&[
                            case.src_ox,
                            case.src_oy,
                            case.src_w as f32,
                            case.src_h as f32,
                        ]);
                        p[16] = 22.0;
                        p[36..40].copy_from_slice(&[
                            radius as f32,
                            f32::from(vertical),
                            f32::from(clamp_edges),
                            2.0,
                        ]);
                        let u_bytes: Vec<u8> = p.iter().flat_map(|v| v.to_le_bytes()).collect();
                        let uniform =
                            device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
                                label: Some("slide-blur-u"),
                                contents: &u_bytes,
                                usage: wgpu::BufferUsages::UNIFORM,
                            });
                        let expected = oracle(&src, case, radius, vertical, clamp_edges);
                        let mut reference: Option<Vec<u8>> = None;
                        let entries: &[(&str, &wgpu::ComputePipeline)] = if radius > 56 {
                            &[("slideBox", &p_scan)]
                        } else {
                            &[
                                ("slideBox", &p_scan),
                                ("slideBoxTiled", &p_tiled),
                                ("slideBoxTiledBlocks", &p_blocks),
                                ("slideBoxTiledPrefix", &p_prefix),
                            ]
                        };
                        for &(entry, pipeline) in entries {
                            let bg = device.create_bind_group(&wgpu::BindGroupDescriptor {
                                label: Some("slide-blur-bg"),
                                layout: &pipeline.get_bind_group_layout(0),
                                entries: &[
                                    wgpu::BindGroupEntry {
                                        binding: 0,
                                        resource: uniform.as_entire_binding(),
                                    },
                                    wgpu::BindGroupEntry {
                                        binding: 1,
                                        resource: wgpu::BindingResource::TextureView(&src_view),
                                    },
                                    wgpu::BindGroupEntry {
                                        binding: 2,
                                        resource: wgpu::BindingResource::TextureView(&out_view),
                                    },
                                ],
                            });
                            let lines = if vertical { case.out_w } else { case.out_h };
                            let dims = if entry == "slideBox" {
                                (lines.div_ceil(64), 1)
                            } else {
                                (case.out_w.div_ceil(16), case.out_h.div_ceil(16))
                            };
                            let mut enc = device.create_command_encoder(&Default::default());
                            {
                                let mut pass = enc.begin_compute_pass(&Default::default());
                                pass.set_pipeline(pipeline);
                                pass.set_bind_group(0, &bg, &[]);
                                pass.dispatch_workgroups(dims.0, dims.1, 1);
                            }
                            queue.submit([enc.finish()]);
                            let got = read_texture(&out_tex, case.out_w, case.out_h);
                            assert_eq!(
                                got, expected,
                                "oracle mismatch case={ci} entry={entry} r={radius} v={vertical} clamp={clamp_edges}"
                            );
                            if let Some(reference) = &reference {
                                assert_eq!(
                                    &got, reference,
                                    "entry mismatch case={ci} entry={entry} r={radius} v={vertical} clamp={clamp_edges}"
                                );
                            } else {
                                reference = Some(got);
                            }
                        }
                    }
                }
            }
        }
    }
}
