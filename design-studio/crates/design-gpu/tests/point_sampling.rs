//! Focused parity and instrumentation evidence for the exact-coverage
//! single-tap sampler (`smp`/`smpIndex`/`smpBytesIndex`/`smpBytes`) in
//! vector.wgsl. Requires a real GPU host:
//! `cargo test --release -p futureox-design-gpu --features hardware-tests --test point_sampling`
//!
//! Every comparison runs both shader variants on one device. The compute probe
//! covers an exhaustive phase/origin grid (including out-of-bounds taps and
//! negative origins) and asserts fast-path-on bytes equal fast-path-off bytes.
//! The render probe covers whole RGB8 and RGBA32F frames: SDR frames must be
//! byte-identical with the instrument sentinel disabled, the green nonzero-k
//! sentinel must never appear on integer-origin SDR frames, and the white
//! "fast path not taken" sentinel must blanket float-module frames even where
//! k is exactly zero.
#![cfg(feature = "hardware-tests")]

use futureox_design_kernel::gpu::{BYTE_VECTOR_SHADER, VECTOR_SHADER};
use std::{sync::mpsc, time::Duration};
use wgpu::util::DeviceExt;

const WIDTH: u32 = 64;
const HEIGHT: u32 = 48;
const PX_COUNT: u32 = 11;
const PY_COUNT: u32 = 9;
const PHASE_COUNT: u32 = 8;
const ORIGIN_COUNT: u32 = 6;
const CASE_COUNT: u32 = PX_COUNT * PY_COUNT * PHASE_COUNT * ORIGIN_COUNT;

const PHASES: [[f32; 2]; PHASE_COUNT as usize] = [
    [0.0, 0.0],
    [0.25, 0.0],
    [0.0, 0.5],
    [0.25, 0.5],
    [0.5, 0.75],
    [0.75, 0.25],
    [0.125, 0.875],
    [0.5, 0.5],
];
const ORIGINS: [[f32; 2]; ORIGIN_COUNT as usize] = [
    [0.0, 0.0],
    [0.5, 0.25],
    [0.125, 0.875],
    [15.5, 11.25],
    [62.0, 46.0],
    [-3.5, -2.25],
];

const WHITE: [u32; 4] = [0x3f80_0000, 0x3f80_0000, 0x3f80_0000, 0x3f80_0000];
const GREEN: [u32; 4] = [0x0000_0000, 0x3f80_0000, 0x0000_0000, 0x3f80_0000];

fn variant(source: &str, fast: bool, instrument: i32) -> String {
    assert!(source.contains("const SMP_POINT_FAST:bool=false;"));
    assert!(source.contains("const SMP_POINT_INSTRUMENT:i32=0;"));
    source
        .replace(
            "const SMP_POINT_FAST:bool=false;",
            &format!("const SMP_POINT_FAST:bool={fast};"),
        )
        .replace(
            "const SMP_POINT_INSTRUMENT:i32=0;",
            &format!("const SMP_POINT_INSTRUMENT:i32={instrument};"),
        )
}

async fn adapter() -> (wgpu::Device, wgpu::Queue) {
    let instance = wgpu::Instance::new(wgpu::InstanceDescriptor {
        backends: wgpu::Backends::PRIMARY,
        ..wgpu::InstanceDescriptor::new_without_display_handle()
    });
    let adapter = instance.request_adapter(&Default::default()).await.unwrap();
    eprintln!("Point sampling adapter: {:?}", adapter.get_info());
    adapter.request_device(&Default::default()).await.unwrap()
}

fn upload(device: &wgpu::Device, queue: &wgpu::Queue, label: &str, format: wgpu::TextureFormat, data: &[u8]) -> wgpu::Texture {
    let bpp = if format == wgpu::TextureFormat::Rgba32Float { 16 } else { 4 };
    let texture = device.create_texture(&wgpu::TextureDescriptor {
        label: Some(label),
        size: wgpu::Extent3d {
            width: WIDTH,
            height: HEIGHT,
            depth_or_array_layers: 1,
        },
        mip_level_count: 1,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format,
        usage: wgpu::TextureUsages::TEXTURE_BINDING | wgpu::TextureUsages::COPY_DST,
        view_formats: &[],
    });
    queue.write_texture(
        wgpu::TexelCopyTextureInfo {
            texture: &texture,
            mip_level: 0,
            origin: wgpu::Origin3d::ZERO,
            aspect: wgpu::TextureAspect::All,
        },
        data,
        wgpu::TexelCopyBufferLayout {
            offset: 0,
            bytes_per_row: Some(WIDTH * bpp),
            rows_per_image: Some(HEIGHT),
        },
        wgpu::Extent3d {
            width: WIDTH,
            height: HEIGHT,
            depth_or_array_layers: 1,
        },
    );
    texture
}

fn byte_pattern(seed: u32) -> Vec<u8> {
    let mut data = Vec::with_capacity((WIDTH * HEIGHT * 4) as usize);
    for y in 0..HEIGHT {
        for x in 0..WIDTH {
            data.extend_from_slice(&[
                ((x * 4 + seed + 8) % 256) as u8,
                ((y * 6 + seed * 3 + 16) % 256) as u8,
                (((x + y) * 5 + seed * 7 + 32) % 256) as u8,
                255,
            ]);
        }
    }
    data
}

fn float_pattern(seed: f32) -> Vec<u8> {
    let mut data = Vec::with_capacity((WIDTH * HEIGHT * 16) as usize);
    for y in 0..HEIGHT {
        for x in 0..WIDTH {
            let texel = [
                0.125 + seed + x as f32 * 0.01,
                0.25 + seed + y as f32 * 0.015,
                0.375 + seed,
                0.5,
            ];
            for channel in texel {
                data.extend_from_slice(&channel.to_le_bytes());
            }
        }
    }
    data
}

/// Output-rect origin u(0), source rects u(1..=3) 64x48, identity local
/// transform, and the byte-surface managed/word-limit slots the sampler reads.
fn params(origin: [f32; 2]) -> [f32; 256] {
    let mut u = [0f32; 256];
    for slot in 0..4 {
        u[slot * 4..slot * 4 + 4].copy_from_slice(&[0., 0., WIDTH as f32, HEIGHT as f32]);
    }
    u[0] = origin[0];
    u[1] = origin[1];
    u[20] = 1.;
    u[22] = 0.;
    u[23] = 1.;
    u[24] = 0.;
    u[25] = 0.;
    u[26] = WIDTH as f32;
    u[27] = HEIGHT as f32;
    u[252] = 0.;
    u[253] = 0.;
    u[254] = 9.;
    u[255] = 19.;
    u
}

fn write_params(queue: &wgpu::Queue, buffer: &wgpu::Buffer, u: &[f32; 256]) {
    let bytes: Vec<u8> = u.iter().flat_map(|v| v.to_le_bytes()).collect();
    queue.write_buffer(buffer, 0, &bytes);
}

fn matte(device: &wgpu::Device, format: wgpu::TextureFormat) -> wgpu::Texture {
    device.create_texture(&wgpu::TextureDescriptor {
        label: Some("Point sampling target"),
        size: wgpu::Extent3d {
            width: WIDTH,
            height: HEIGHT,
            depth_or_array_layers: 1,
        },
        mip_level_count: 1,
        sample_count: 1,
        dimension: wgpu::TextureDimension::D2,
        format,
        usage: wgpu::TextureUsages::RENDER_ATTACHMENT | wgpu::TextureUsages::COPY_SRC,
        view_formats: &[],
    })
}

fn readback(device: &wgpu::Device, queue: &wgpu::Queue, texture: &wgpu::Texture, bpp: u32) -> Vec<u8> {
    let size = WIDTH * HEIGHT * bpp;
    let buffer = device.create_buffer(&wgpu::BufferDescriptor {
        label: Some("Point sampling readback"),
        size: u64::from(size),
        usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
        mapped_at_creation: false,
    });
    let mut encoder = device.create_command_encoder(&Default::default());
    encoder.copy_texture_to_buffer(
        wgpu::TexelCopyTextureInfo {
            texture,
            mip_level: 0,
            origin: wgpu::Origin3d::ZERO,
            aspect: wgpu::TextureAspect::All,
        },
        wgpu::TexelCopyBufferInfo {
            buffer: &buffer,
            layout: wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(WIDTH * bpp),
                rows_per_image: Some(HEIGHT),
            },
        },
        wgpu::Extent3d {
            width: WIDTH,
            height: HEIGHT,
            depth_or_array_layers: 1,
        },
    );
    queue.submit([encoder.finish()]);
    let (tx, rx) = mpsc::sync_channel(1);
    buffer.map_async(wgpu::MapMode::Read, .., move |r| tx.send(r).unwrap());
    device
        .poll(wgpu::PollType::Wait {
            submission_index: None,
            timeout: Some(Duration::from_secs(30)),
        })
        .unwrap();
    rx.recv_timeout(Duration::from_secs(1)).unwrap().unwrap();
    let bytes = buffer.get_mapped_range(..).unwrap().to_vec();
    buffer.unmap();
    bytes
}

fn differing(chunk: u32, a: &[u8], b: &[u8]) -> usize {
    assert_eq!(a.len(), b.len());
    a.chunks_exact(chunk as usize)
        .zip(b.chunks_exact(chunk as usize))
        .filter(|(a, b)| a != b)
        .count()
}

fn render_layout(device: &wgpu::Device, format: wgpu::TextureFormat) -> wgpu::BindGroupLayout {
    let _ = format;
    device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
        label: Some("Point sampling render layout"),
        entries: &[
            wgpu::BindGroupLayoutEntry {
                binding: 0,
                visibility: wgpu::ShaderStages::VERTEX_FRAGMENT,
                ty: wgpu::BindingType::Buffer {
                    ty: wgpu::BufferBindingType::Uniform,
                    has_dynamic_offset: false,
                    min_binding_size: std::num::NonZeroU64::new(1024),
                },
                count: None,
            },
            texture_entry(1, wgpu::ShaderStages::VERTEX_FRAGMENT),
            texture_entry(2, wgpu::ShaderStages::VERTEX_FRAGMENT),
            texture_entry(3, wgpu::ShaderStages::VERTEX_FRAGMENT),
            wgpu::BindGroupLayoutEntry {
                binding: 4,
                visibility: wgpu::ShaderStages::FRAGMENT,
                ty: wgpu::BindingType::Buffer {
                    ty: wgpu::BufferBindingType::Storage { read_only: true },
                    has_dynamic_offset: false,
                    min_binding_size: std::num::NonZeroU64::new(16),
                },
                count: None,
            },
            texture_entry(5, wgpu::ShaderStages::VERTEX_FRAGMENT),
        ],
    })
}

fn texture_entry(binding: u32, visibility: wgpu::ShaderStages) -> wgpu::BindGroupLayoutEntry {
    wgpu::BindGroupLayoutEntry {
        binding,
        visibility,
        ty: wgpu::BindingType::Texture {
            sample_type: wgpu::TextureSampleType::Float { filterable: false },
            view_dimension: wgpu::TextureViewDimension::D2,
            multisampled: false,
        },
        count: None,
    }
}

#[allow(clippy::too_many_arguments)]
fn render(
    device: &wgpu::Device,
    queue: &wgpu::Queue,
    source: &str,
    format: wgpu::TextureFormat,
    u: &[f32; 256],
    uniform: &wgpu::Buffer,
    curves: &wgpu::Buffer,
    layout: &wgpu::BindGroupLayout,
    views: &[wgpu::TextureView; 4],
) -> Vec<u8> {
    let bpp = if format == wgpu::TextureFormat::Rgba32Float { 16 } else { 4 };
    let module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
        label: Some("Point sampling variant"),
        source: wgpu::ShaderSource::Wgsl(source.into()),
    });
    let pipeline_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
        label: Some("Point sampling render"),
        bind_group_layouts: &[Some(layout)],
        immediate_size: 0,
    });
    let pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
        label: Some("Point sampling render"),
        layout: Some(&pipeline_layout),
        vertex: wgpu::VertexState {
            module: &module,
            entry_point: Some("quad"),
            compilation_options: Default::default(),
            buffers: &[],
        },
        fragment: Some(wgpu::FragmentState {
            module: &module,
            entry_point: Some("fragment"),
            compilation_options: Default::default(),
            targets: &[Some(wgpu::ColorTargetState {
                format,
                blend: None,
                write_mask: wgpu::ColorWrites::ALL,
            })],
        }),
        primitive: Default::default(),
        depth_stencil: None,
        multisample: Default::default(),
        multiview_mask: None,
        cache: None,
    });
    let bind = device.create_bind_group(&wgpu::BindGroupDescriptor {
        label: Some("Point sampling render"),
        layout,
        entries: &[
            wgpu::BindGroupEntry {
                binding: 0,
                resource: uniform.as_entire_binding(),
            },
            wgpu::BindGroupEntry {
                binding: 1,
                resource: wgpu::BindingResource::TextureView(&views[0]),
            },
            wgpu::BindGroupEntry {
                binding: 2,
                resource: wgpu::BindingResource::TextureView(&views[1]),
            },
            wgpu::BindGroupEntry {
                binding: 3,
                resource: wgpu::BindingResource::TextureView(&views[2]),
            },
            wgpu::BindGroupEntry {
                binding: 4,
                resource: curves.as_entire_binding(),
            },
            wgpu::BindGroupEntry {
                binding: 5,
                resource: wgpu::BindingResource::TextureView(&views[3]),
            },
        ],
    });
    write_params(queue, uniform, u);
    let target = matte(device, format);
    let target_view = target.create_view(&Default::default());
    let mut encoder = device.create_command_encoder(&Default::default());
    {
        let mut pass = encoder.begin_render_pass(&wgpu::RenderPassDescriptor {
            label: Some("Point sampling render"),
            color_attachments: &[Some(wgpu::RenderPassColorAttachment {
                view: &target_view,
                depth_slice: None,
                resolve_target: None,
                ops: wgpu::Operations {
                    load: wgpu::LoadOp::Clear(wgpu::Color::BLACK),
                    store: wgpu::StoreOp::Store,
                },
            })],
            ..Default::default()
        });
        pass.set_pipeline(&pipeline);
        pass.set_bind_group(0, &bind, &[]);
        pass.draw(0..3, 0..1);
    }
    queue.submit([encoder.finish()]);
    readback(device, queue, &target, bpp)
}

/// GPU-side probe: same case index arithmetic as the Rust expectation below.
fn probe_source(shader: &str) -> String {
    format!(
        r#"{shader}
@group(0) @binding(6) var<storage,read_write> probe:array<vec4<u32>>;
@compute @workgroup_size(64) fn smpProbe(@builtin(global_invocation_id) gid:vec3<u32>){{
 let index=gid.x;
 if(index>={CASE_COUNT}u){{return;}}
 let px=f32(index%{PX_COUNT}u)*6.0;
 let py=f32((index/{PX_COUNT}u)%{PY_COUNT}u)*5.0;
 let phaseIndex=(index/{PX}u)%{PHASE}u;
 var phase=vec2<f32>(0.);
 if(phaseIndex==1u){{phase=vec2<f32>(0.25,0.);}}
 else if(phaseIndex==2u){{phase=vec2<f32>(0.,0.5);}}
 else if(phaseIndex==3u){{phase=vec2<f32>(0.25,0.5);}}
 else if(phaseIndex==4u){{phase=vec2<f32>(0.5,0.75);}}
 else if(phaseIndex==5u){{phase=vec2<f32>(0.75,0.25);}}
 else if(phaseIndex==6u){{phase=vec2<f32>(0.125,0.875);}}
 else if(phaseIndex==7u){{phase=vec2<f32>(0.5,0.5);}}
 let originIndex=(index/{PHASE_TOTAL}u)%{ORIGIN_COUNT}u;
 var origin=vec2<f32>(0.);
 if(originIndex==1u){{origin=vec2<f32>(0.5,0.25);}}
 else if(originIndex==2u){{origin=vec2<f32>(0.125,0.875);}}
 else if(originIndex==3u){{origin=vec2<f32>(15.5,11.25);}}
 else if(originIndex==4u){{origin=vec2<f32>(62.,46.);}}
 else if(originIndex==5u){{origin=vec2<f32>(-3.5,-2.25);}}
 let position=vec2<f32>(px+phase.x+0.5,py+phase.y+0.5);
 let rect=vec4<f32>(origin,{WIDTH}.0,{HEIGHT}.0);
 let shifted=position-origin;
 probe[index*4u]=bitcast<vec4<u32>>(smp(sourceA,position,rect));
 probe[index*4u+1u]=bitcast<vec4<u32>>(smpIndex(sourceB,shifted,rect));
 probe[index*4u+2u]=bitcast<vec4<u32>>(smpBytesIndex(sourceB,shifted,rect));
 probe[index*4u+3u]=bitcast<vec4<u32>>(smpBytes(sourceA,position,rect));
}}"#,
        PX = PX_COUNT * PY_COUNT,
        PHASE = PHASE_COUNT,
        PHASE_TOTAL = PX_COUNT * PY_COUNT * PHASE_COUNT,
    )
}

fn compute_layout(device: &wgpu::Device) -> wgpu::BindGroupLayout {
    device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
        label: Some("Point sampling compute layout"),
        entries: &[
            wgpu::BindGroupLayoutEntry {
                binding: 0,
                visibility: wgpu::ShaderStages::COMPUTE,
                ty: wgpu::BindingType::Buffer {
                    ty: wgpu::BufferBindingType::Uniform,
                    has_dynamic_offset: false,
                    min_binding_size: std::num::NonZeroU64::new(1024),
                },
                count: None,
            },
            texture_entry(1, wgpu::ShaderStages::COMPUTE),
            texture_entry(2, wgpu::ShaderStages::COMPUTE),
            texture_entry(3, wgpu::ShaderStages::COMPUTE),
            wgpu::BindGroupLayoutEntry {
                binding: 4,
                visibility: wgpu::ShaderStages::COMPUTE,
                ty: wgpu::BindingType::Buffer {
                    ty: wgpu::BufferBindingType::Storage { read_only: true },
                    has_dynamic_offset: false,
                    min_binding_size: std::num::NonZeroU64::new(16),
                },
                count: None,
            },
            texture_entry(5, wgpu::ShaderStages::COMPUTE),
            wgpu::BindGroupLayoutEntry {
                binding: 6,
                visibility: wgpu::ShaderStages::COMPUTE,
                ty: wgpu::BindingType::Buffer {
                    ty: wgpu::BufferBindingType::Storage { read_only: false },
                    has_dynamic_offset: false,
                    min_binding_size: std::num::NonZeroU64::new((CASE_COUNT * 4 * 16) as u64),
                },
                count: None,
            },
        ],
    })
}

#[allow(clippy::too_many_arguments)]
fn run_probe(
    device: &wgpu::Device,
    queue: &wgpu::Queue,
    source: &str,
    uniform: &wgpu::Buffer,
    curves: &wgpu::Buffer,
    layout: &wgpu::BindGroupLayout,
    views: &[wgpu::TextureView; 4],
) -> Vec<u32> {
    let module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
        label: Some("Point sampling probe"),
        source: wgpu::ShaderSource::Wgsl(source.into()),
    });
    let pipeline_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
        label: Some("Point sampling probe"),
        bind_group_layouts: &[Some(layout)],
        immediate_size: 0,
    });
    let pipeline = device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
        label: Some("Point sampling probe"),
        layout: Some(&pipeline_layout),
        module: &module,
        entry_point: Some("smpProbe"),
        compilation_options: Default::default(),
        cache: None,
    });
    let output = device.create_buffer(&wgpu::BufferDescriptor {
        label: Some("Point sampling probe output"),
        size: u64::from(CASE_COUNT * 4 * 16),
        usage: wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_SRC,
        mapped_at_creation: false,
    });
    let read = device.create_buffer(&wgpu::BufferDescriptor {
        label: Some("Point sampling probe readback"),
        size: output.size(),
        usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
        mapped_at_creation: false,
    });
    let bind = device.create_bind_group(&wgpu::BindGroupDescriptor {
        label: Some("Point sampling probe"),
        layout,
        entries: &[
            wgpu::BindGroupEntry {
                binding: 0,
                resource: uniform.as_entire_binding(),
            },
            wgpu::BindGroupEntry {
                binding: 1,
                resource: wgpu::BindingResource::TextureView(&views[0]),
            },
            wgpu::BindGroupEntry {
                binding: 2,
                resource: wgpu::BindingResource::TextureView(&views[1]),
            },
            wgpu::BindGroupEntry {
                binding: 3,
                resource: wgpu::BindingResource::TextureView(&views[2]),
            },
            wgpu::BindGroupEntry {
                binding: 4,
                resource: curves.as_entire_binding(),
            },
            wgpu::BindGroupEntry {
                binding: 5,
                resource: wgpu::BindingResource::TextureView(&views[3]),
            },
            wgpu::BindGroupEntry {
                binding: 6,
                resource: output.as_entire_binding(),
            },
        ],
    });
    let mut encoder = device.create_command_encoder(&Default::default());
    {
        let mut pass = encoder.begin_compute_pass(&Default::default());
        pass.set_pipeline(&pipeline);
        pass.set_bind_group(0, &bind, &[]);
        pass.dispatch_workgroups(CASE_COUNT.div_ceil(64), 1, 1);
    }
    encoder.copy_buffer_to_buffer(&output, 0, &read, 0, output.size());
    queue.submit([encoder.finish()]);
    let (tx, rx) = mpsc::sync_channel(1);
    read.map_async(wgpu::MapMode::Read, .., move |r| tx.send(r).unwrap());
    device
        .poll(wgpu::PollType::Wait {
            submission_index: None,
            timeout: Some(Duration::from_secs(30)),
        })
        .unwrap();
    rx.recv_timeout(Duration::from_secs(1)).unwrap().unwrap();
    let words: Vec<u32> = read
        .get_mapped_range(..)
        .unwrap()
        .chunks_exact(4)
        .map(|b| u32::from_le_bytes(b.try_into().unwrap()))
        .collect();
    read.unmap();
    words
}

fn case_parts(index: u32) -> ([f32; 2], [f32; 2]) {
    let px = index % PX_COUNT;
    let py = (index / PX_COUNT) % PY_COUNT;
    let phase_index = (index / (PX_COUNT * PY_COUNT)) % PHASE_COUNT;
    let origin_index = (index / (PX_COUNT * PY_COUNT * PHASE_COUNT)) % ORIGIN_COUNT;
    let phase = PHASES[phase_index as usize];
    let origin = ORIGINS[origin_index as usize];
    (
        [
            px as f32 * 6.0 + phase[0] + 0.5,
            py as f32 * 5.0 + phase[1] + 0.5,
        ],
        origin,
    )
}

fn fract(value: f32) -> f32 {
    value - value.floor()
}

/// q fed to each helper: smp/smpBytes shift by the half-pixel centre, the
/// Index variants receive the already-shifted texture coordinate.
fn helper_phase(index: u32, helper: usize) -> (f32, f32) {
    let (position, origin) = case_parts(index);
    let (qx, qy) = if helper == 1 || helper == 2 {
        (position[0] - origin[0], position[1] - origin[1])
    } else {
        (
            position[0] - origin[0] - 0.5,
            position[1] - origin[1] - 0.5,
        )
    };
    (fract(qx), fract(qy))
}

#[tokio::test]
async fn sampler_helpers_match_bitwise_and_take_only_the_zero_phase_path() {
    let (device, queue) = adapter().await;
    let a = upload(&device, &queue, "probe A", wgpu::TextureFormat::Rgba8Unorm, &byte_pattern(0));
    let b = upload(&device, &queue, "probe B", wgpu::TextureFormat::Rgba8Unorm, &byte_pattern(11));
    let c = upload(&device, &queue, "probe C", wgpu::TextureFormat::Rgba8Unorm, &byte_pattern(23));
    let d = upload(&device, &queue, "probe D", wgpu::TextureFormat::Rgba8Unorm, &byte_pattern(37));
    let views = [
        a.create_view(&Default::default()),
        b.create_view(&Default::default()),
        c.create_view(&Default::default()),
        d.create_view(&Default::default()),
    ];
    let uniform = device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
        label: Some("Point sampling probe uniform"),
        contents: &[0u8; 1024],
        usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
    });
    let curves = device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
        label: Some("Point sampling probe curves"),
        contents: &[0u8; 1024],
        usage: wgpu::BufferUsages::STORAGE,
    });
    let layout = compute_layout(&device);

    let reference = run_probe(
        &device,
        &queue,
        &probe_source(&variant(BYTE_VECTOR_SHADER, true, 0)),
        &uniform,
        &curves,
        &layout,
        &views,
    );
    let disabled = run_probe(
        &device,
        &queue,
        &probe_source(&variant(BYTE_VECTOR_SHADER, false, 0)),
        &uniform,
        &curves,
        &layout,
        &views,
    );
    assert_eq!(reference.len(), (CASE_COUNT * 16) as usize);
    for case in 0..CASE_COUNT {
        for helper in 0..4 {
            let base = (case * 16 + helper * 4) as usize;
            assert_eq!(
                reference[base..base + 4],
                disabled[base..base + 4],
                "fast-path on/off bytes differ: case={case} helper={helper} {:?}",
                case_parts(case)
            );
        }
    }

    let nonzero = run_probe(
        &device,
        &queue,
        &probe_source(&variant(BYTE_VECTOR_SHADER, true, 2)),
        &uniform,
        &curves,
        &layout,
        &views,
    );
    let mut fast = 0u32;
    let mut slow = 0u32;
    for case in 0..CASE_COUNT {
        for helper in 0..4 {
            let base = (case * 16 + helper * 4) as usize;
            let (kx, ky) = helper_phase(case, helper as usize);
            if kx == 0.0 && ky == 0.0 {
                fast += 1;
                assert_eq!(
                    nonzero[base..base + 4],
                    reference[base..base + 4],
                    "zero-phase case left the fast path: case={case} helper={helper} {:?}",
                    case_parts(case)
                );
            } else {
                slow += 1;
                assert_eq!(
                    nonzero[base..base + 4],
                    GREEN,
                    "nonzero-phase case lacked the sentinel: case={case} helper={helper} k=({kx},{ky})"
                );
            }
        }
    }
    assert!(fast > 0 && slow > 0, "probe must cover both paths: fast={fast} slow={slow}");
    println!("compute probe: fast-path cases={fast} fallback cases={slow} (bitwise on/off equal)");

    let all_white = run_probe(
        &device,
        &queue,
        &probe_source(&variant(BYTE_VECTOR_SHADER, false, 1)),
        &uniform,
        &curves,
        &layout,
        &views,
    );
    assert!(
        all_white
            .chunks_exact(4)
            .all(|w| w.iter().eq(WHITE.iter())),
        "negative control: instrumented fast-path-off build must sentinel every sample"
    );
}

#[tokio::test]
async fn sdr_frames_take_the_fast_path_and_float_frames_never_do() {
    let (device, queue) = adapter().await;
    let a = upload(&device, &queue, "frame A", wgpu::TextureFormat::Rgba8Unorm, &byte_pattern(0));
    let b = upload(&device, &queue, "frame B", wgpu::TextureFormat::Rgba8Unorm, &byte_pattern(11));
    let c = upload(&device, &queue, "frame C", wgpu::TextureFormat::Rgba8Unorm, &byte_pattern(23));
    let d = upload(&device, &queue, "frame D", wgpu::TextureFormat::Rgba8Unorm, &byte_pattern(37));
    let views = [
        a.create_view(&Default::default()),
        b.create_view(&Default::default()),
        c.create_view(&Default::default()),
        d.create_view(&Default::default()),
    ];
    let uniform = device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
        label: Some("Point sampling frame uniform"),
        contents: &[0u8; 1024],
        usage: wgpu::BufferUsages::UNIFORM | wgpu::BufferUsages::COPY_DST,
    });
    let curves = device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
        label: Some("Point sampling frame curves"),
        contents: &[0u8; 1024],
        usage: wgpu::BufferUsages::STORAGE,
    });
    let layout = render_layout(&device, wgpu::TextureFormat::Rgba8Unorm);

    for (mode, blend, opacity) in [(0., 0., 1.), (3., 0., 0.5), (26., 0., 1.), (29., 0., 0.5)] {
        for origin in [[0., 0.], [0.25, 0.75]] {
            let mut u = params(origin);
            u[16] = mode;
            u[17] = blend;
            u[18] = opacity;
            let reference = render(
                &device,
                &queue,
                &variant(BYTE_VECTOR_SHADER, true, 0),
                wgpu::TextureFormat::Rgba8Unorm,
                &u,
                &uniform,
                &curves,
                &layout,
                &views,
            );
            let disabled = render(
                &device,
                &queue,
                &variant(BYTE_VECTOR_SHADER, false, 0),
                wgpu::TextureFormat::Rgba8Unorm,
                &u,
                &uniform,
                &curves,
                &layout,
                &views,
            );
            assert_eq!(
                differing(4, &reference, &disabled),
                0,
                "SDR mode {mode} origin {origin:?}: fast-path on/off frames differ"
            );
            let nonzero = render(
                &device,
                &queue,
                &variant(BYTE_VECTOR_SHADER, true, 2),
                wgpu::TextureFormat::Rgba8Unorm,
                &u,
                &uniform,
                &curves,
                &layout,
                &views,
            );
            let sentinel = render(
                &device,
                &queue,
                &variant(BYTE_VECTOR_SHADER, true, 1),
                wgpu::TextureFormat::Rgba8Unorm,
                &u,
                &uniform,
                &curves,
                &layout,
                &views,
            );
            let control = render(
                &device,
                &queue,
                &variant(BYTE_VECTOR_SHADER, false, 1),
                wgpu::TextureFormat::Rgba8Unorm,
                &u,
                &uniform,
                &curves,
                &layout,
                &views,
            );
            let fallback = differing(4, &nonzero, &reference);
            if origin == [0., 0.] {
                assert_eq!(fallback, 0, "SDR mode {mode}: integer-origin frame left the fast path");
                assert_eq!(
                    differing(4, &sentinel, &reference),
                    0,
                    "SDR mode {mode}: fast-path-taken sentinel leaked on an integer-origin frame"
                );
            } else {
                assert_ne!(
                    fallback, 0,
                    "SDR mode {mode}: fractional origin must visibly stay on the fallback"
                );
                println!("SDR mode {mode} fractional origin: {fallback} pixels on the fallback path");
            }
            assert_ne!(
                differing(4, &control, &reference),
                0,
                "SDR mode {mode} origin {origin:?}: negative control failed to expose samples"
            );
        }
    }

    let fa = upload(&device, &queue, "float A", wgpu::TextureFormat::Rgba32Float, &float_pattern(0.0625));
    let fb = upload(&device, &queue, "float B", wgpu::TextureFormat::Rgba32Float, &float_pattern(0.125));
    let fc = upload(&device, &queue, "float C", wgpu::TextureFormat::Rgba32Float, &float_pattern(0.1875));
    let fd = upload(&device, &queue, "float D", wgpu::TextureFormat::Rgba32Float, &float_pattern(0.25));
    let float_views = [
        fa.create_view(&Default::default()),
        fb.create_view(&Default::default()),
        fc.create_view(&Default::default()),
        fd.create_view(&Default::default()),
    ];
    let float_layout = render_layout(&device, wgpu::TextureFormat::Rgba32Float);
    let mut u = params([0., 0.]);
    u[16] = 0.;
    u[240] = 1.;
    let reference = render(
        &device,
        &queue,
        &variant(VECTOR_SHADER, true, 0),
        wgpu::TextureFormat::Rgba32Float,
        &u,
        &uniform,
        &curves,
        &float_layout,
        &float_views,
    );
    let disabled = render(
        &device,
        &queue,
        &variant(VECTOR_SHADER, false, 0),
        wgpu::TextureFormat::Rgba32Float,
        &u,
        &uniform,
        &curves,
        &float_layout,
        &float_views,
    );
    assert_eq!(differing(16, &reference, &disabled), 0, "float fast-path on/off frames differ");
    let sentinel = render(
        &device,
        &queue,
        &variant(VECTOR_SHADER, true, 1),
        wgpu::TextureFormat::Rgba32Float,
        &u,
        &uniform,
        &curves,
        &float_layout,
        &float_views,
    );
    assert_eq!(
        differing(16, &sentinel, &reference),
        (WIDTH * HEIGHT) as usize,
        "float surfaces must never take the byte fast path, even at k=(0,0)"
    );
    let nonzero = render(
        &device,
        &queue,
        &variant(VECTOR_SHADER, true, 2),
        wgpu::TextureFormat::Rgba32Float,
        &u,
        &uniform,
        &curves,
        &float_layout,
        &float_views,
    );
    assert_eq!(
        differing(16, &nonzero, &reference),
        0,
        "integer-origin float frame unexpectedly reported a nonzero phase"
    );

    let mut uf = params([0.25, 0.75]);
    uf[16] = 0.;
    uf[240] = 1.;
    let reference_f = render(
        &device,
        &queue,
        &variant(VECTOR_SHADER, true, 0),
        wgpu::TextureFormat::Rgba32Float,
        &uf,
        &uniform,
        &curves,
        &float_layout,
        &float_views,
    );
    let disabled_f = render(
        &device,
        &queue,
        &variant(VECTOR_SHADER, false, 0),
        wgpu::TextureFormat::Rgba32Float,
        &uf,
        &uniform,
        &curves,
        &float_layout,
        &float_views,
    );
    assert_eq!(
        differing(16, &reference_f, &disabled_f),
        0,
        "float fast-path on/off frames differ at a fractional origin"
    );
    let nonzero_f = render(
        &device,
        &queue,
        &variant(VECTOR_SHADER, true, 2),
        wgpu::TextureFormat::Rgba32Float,
        &uf,
        &uniform,
        &curves,
        &float_layout,
        &float_views,
    );
    let float_phase = differing(16, &nonzero_f, &reference_f);
    assert!(
        float_phase > 0,
        "fractional-origin float frame reported k=(0,0) everywhere"
    );
    println!("float fractional-origin frame: {float_phase} pixels carried nonzero k");

    let mut um = params([0., 0.]);
    um[16] = 0.;
    um[240] = 0.;
    let mix_reference = render(
        &device,
        &queue,
        &variant(VECTOR_SHADER, true, 0),
        wgpu::TextureFormat::Rgba32Float,
        &um,
        &uniform,
        &curves,
        &float_layout,
        &float_views,
    );
    let mix_disabled = render(
        &device,
        &queue,
        &variant(VECTOR_SHADER, false, 0),
        wgpu::TextureFormat::Rgba32Float,
        &um,
        &uniform,
        &curves,
        &float_layout,
        &float_views,
    );
    assert_eq!(
        differing(16, &mix_reference, &mix_disabled),
        0,
        "float module mix branch changed with the fast-path switch"
    );
    let mix_sentinel = render(
        &device,
        &queue,
        &variant(VECTOR_SHADER, true, 1),
        wgpu::TextureFormat::Rgba32Float,
        &um,
        &uniform,
        &curves,
        &float_layout,
        &float_views,
    );
    assert_eq!(
        differing(16, &mix_sentinel, &mix_reference),
        (WIDTH * HEIGHT) as usize,
        "float module must never take the fast path through the mix branch either"
    );
}
