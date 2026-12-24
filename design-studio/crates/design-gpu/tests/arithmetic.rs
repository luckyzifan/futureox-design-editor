//! Exercise production shader helpers, with independent exact-rational fixtures.
use std::{sync::mpsc, time::Duration};
use wgpu::util::DeviceExt;

#[tokio::test]
#[cfg_attr(not(feature = "hardware-tests"), ignore = "requires a real GPU")]
async fn shader_arithmetic_matches_exact_rational_oracle() {
    let corpus: serde_json::Value = serde_json::from_str(include_str!(
        "../../../../testing/fixtures/design/arithmetic-vectors.json"
    ))
    .unwrap();
    let rows = corpus["vectors"].as_array().unwrap();
    let input: Vec<u8> = rows
        .iter()
        .flat_map(|r| (0..4).flat_map(move |i| (r[i].as_u64().unwrap() as u32).to_le_bytes()))
        .collect();
    let source = include_str!("../../design-gpu-packet/shaders/vector.wgsl");
    let helpers = source.split("fn paintUV").next().unwrap();
    let start = helpers.find("fn fixedLinear").unwrap();
    let end = helpers.find("fn scaledPositive64").unwrap();
    let shader = format!(
        "{}{}\n{}\n{}\n{}",
        &helpers[..start],
        &helpers[end..],
        &source[source.find("fn tentWeight").unwrap()..source.find("fn blurAt").unwrap()],
        &source[source.find("fn matPower5").unwrap()..source.find("fn materialSample").unwrap()],
        r#"
@group(0) @binding(0) var<storage,read> inputs:array<vec4<u32>>;
@group(0) @binding(1) var<storage,read_write> outputs:array<u32>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id:vec3<u32>){
 if(id.x>=arrayLength(&inputs)){return;}let v=inputs[id.x];var result=0.;
 if(v.x==0u){result=divideRN(bitcast<f32>(v.y),bitcast<f32>(v.z));}
 else if(v.x==1u){result=colourMix(f32(v.y),f32(v.z),bitcast<f32>(v.w));}
 else if(v.x==2u){result=scaledPositive64(v.yz,v.w);}
 else if(v.x==3u){result=addRN(bitcast<f32>(v.y),bitcast<f32>(v.z));}
 else if(v.x==4u){result=mulRN(bitcast<f32>(v.y),bitcast<f32>(v.z));}
 else if(v.x==5u){result=sqrtRN(bitcast<f32>(v.y));}
 else if(v.x==7u){result=materialRoot5(bitcast<f32>(v.y));}
 else if(v.x==8u){result=positiveFmaRN(bitcast<f32>(v.y),bitcast<f32>(v.z),bitcast<f32>(v.w));}
 else if(v.x==9u){result=constantColorBlendRN(bitcast<f32>(v.y),bitcast<f32>(v.z),bitcast<f32>(v.w));}
 else if(v.x==10u){result=fmaRN(bitcast<f32>(v.y),bitcast<f32>(v.z),bitcast<f32>(v.w));}
 else{result=tentWeight(bitcast<f32>(v.y),f32(v.z));}outputs[id.x]=bitcast<u32>(result);
}"#
    );
    let instance = wgpu::Instance::new(wgpu::InstanceDescriptor {
        backends: wgpu::Backends::PRIMARY,
        ..wgpu::InstanceDescriptor::new_without_display_handle()
    });
    let adapter = instance.request_adapter(&Default::default()).await.unwrap();
    eprintln!("Arithmetic adapter: {:?}", adapter.get_info());
    let (device, queue) = adapter.request_device(&Default::default()).await.unwrap();
    let module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
        label: Some("Production arithmetic oracle"),
        source: wgpu::ShaderSource::Wgsl(shader.into()),
    });
    let pipeline = device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
        label: None,
        layout: None,
        module: &module,
        entry_point: Some("main"),
        compilation_options: Default::default(),
        cache: None,
    });
    let input = device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
        label: None,
        contents: &input,
        usage: wgpu::BufferUsages::STORAGE,
    });
    let size = rows.len() as u64 * 4;
    let output = device.create_buffer(&wgpu::BufferDescriptor {
        label: None,
        size,
        usage: wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_SRC,
        mapped_at_creation: false,
    });
    let readback = device.create_buffer(&wgpu::BufferDescriptor {
        label: None,
        size,
        usage: wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST,
        mapped_at_creation: false,
    });
    let bind = device.create_bind_group(&wgpu::BindGroupDescriptor {
        label: None,
        layout: &pipeline.get_bind_group_layout(0),
        entries: &[
            wgpu::BindGroupEntry {
                binding: 0,
                resource: input.as_entire_binding(),
            },
            wgpu::BindGroupEntry {
                binding: 1,
                resource: output.as_entire_binding(),
            },
        ],
    });
    let mut encoder = device.create_command_encoder(&Default::default());
    {
        let mut pass = encoder.begin_compute_pass(&Default::default());
        pass.set_pipeline(&pipeline);
        pass.set_bind_group(0, &bind, &[]);
        pass.dispatch_workgroups((rows.len() as u32).div_ceil(64), 1, 1);
    }
    encoder.copy_buffer_to_buffer(&output, 0, &readback, 0, size);
    queue.submit([encoder.finish()]);
    let (tx, rx) = mpsc::sync_channel(1);
    readback.map_async(wgpu::MapMode::Read, .., move |v| {
        tx.send(v).unwrap();
    });
    device
        .poll(wgpu::PollType::Wait {
            submission_index: None,
            timeout: Some(Duration::from_secs(30)),
        })
        .unwrap();
    rx.recv_timeout(Duration::from_secs(1)).unwrap().unwrap();
    let mapped = readback.get_mapped_range(..).unwrap();
    let mut failures = Vec::new();
    for (i, bytes) in mapped.chunks_exact(4).enumerate() {
        let actual = u32::from_le_bytes(bytes.try_into().unwrap());
        let expected = rows[i][4].as_u64().unwrap() as u32;
        if actual != expected {
            failures.push(serde_json::json!({"index":i,"input":rows[i],"actual":actual}));
        }
    }
    eprintln!(
        "{} arithmetic vectors; {} bit differences; first {:?}",
        rows.len(),
        failures.len(),
        &failures[..failures.len().min(8)]
    );
    assert!(
        failures.is_empty(),
        "production shader arithmetic differs from exact oracle"
    );
}

#[tokio::test]
#[cfg_attr(not(feature = "hardware-tests"), ignore = "requires a real GPU")]
async fn u128_q24_algorithm_d_matches_exact_u128_oracle_on_gpu() {
    fn oracle_q24(numer: u128, denom: u64) -> u32 {
        if denom == 0 {
            return 0;
        }
        let d = u128::from(denom);
        let q = (numer / d) as u32;
        let rem = numer % d;
        let twice = rem << 1;
        let up = twice > d || (twice == d && (q & 1) != 0);
        q + u32::from(up)
    }

    let mut cases: Vec<(u128, u64)> = Vec::new();
    // Exact half-tie, +-1 ULP boundary, and multi-limb carry cases across
    // small, medium, and near-64-bit denominators (including 6*sig^2).
    let denoms: &[u64] = &[
        1,
        6,
        24,
        1 << 23,
        (1 << 46) * 6,
        (0x00ff_ffff_u64 * 0x00ff_ffff_u64) * 6,
        u64::MAX / 3,
        u64::MAX,
    ];
    for &den in denoms {
        let d = u128::from(den);
        let half = d / 2;
        for q in [
            0_u128,
            1,
            2,
            3,
            17,
            255,
            65535,
            1 << 20,
            (1 << 23) - 1,
            1 << 23,
            (1 << 24) - 2,
            (1 << 24) - 1,
        ] {
            let base = q * d;
            cases.push((base, den));
            if q > 0 {
                cases.push((base - 1, den));
            }
            if base + 1 < (1_u128 << 24) * d {
                cases.push((base + 1, den));
            }
            if den >= 2 && base + half < (1_u128 << 24) * d {
                cases.push((base + half, den));
                if half > 0 {
                    cases.push((base + half - 1, den));
                }
                if base + half + 1 < (1_u128 << 24) * d {
                    cases.push((base + half + 1, den));
                }
            }
            if base + d - 1 < (1_u128 << 24) * d {
                cases.push((base + d - 1, den));
            }
        }
    }

    let mut input_bytes = Vec::with_capacity(cases.len() * 32);
    for &(n, den) in &cases {
        let words = [
            n as u32,
            (n >> 32) as u32,
            (n >> 64) as u32,
            (n >> 96) as u32,
            den as u32,
            (den >> 32) as u32,
            0_u32,
            0_u32,
        ];
        for w in words {
            input_bytes.extend_from_slice(&w.to_le_bytes());
        }
    }

    let source = include_str!("../../design-gpu-packet/shaders/vector.wgsl");
    let wide_mul = &source[source.find("fn wideMultiply").unwrap()..source.find("fn add64").unwrap()];
    let q24_block = &source[source.find("fn u128_shl").unwrap()..source.find("fn shl64").unwrap()];
    let shader = format!(
        "{wide_mul}\n{q24_block}\n{}",
        r#"
struct Case { n: vec4<u32>, den: vec4<u32> };
@group(0) @binding(0) var<storage,read> cases: array<Case>;
@group(0) @binding(1) var<storage,read_write> outputs: array<u32>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id: vec3<u32>) {
 if (id.x >= arrayLength(&cases)) { return; }
 let c = cases[id.x];
 outputs[id.x] = u128_q24(c.n, c.den.xy);
}"#
    );

    let instance = wgpu::Instance::new(wgpu::InstanceDescriptor {
        backends: wgpu::Backends::PRIMARY,
        ..wgpu::InstanceDescriptor::new_without_display_handle()
    });
    let adapter = instance.request_adapter(&Default::default()).await.unwrap();
    let (device, queue) = adapter.request_device(&Default::default()).await.unwrap();
    let module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
        label: Some("Production u128_q24 oracle"),
        source: wgpu::ShaderSource::Wgsl(shader.into()),
    });
    let pipeline = device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
        label: None,
        layout: None,
        module: &module,
        entry_point: Some("main"),
        compilation_options: Default::default(),
        cache: None,
    });
    let input = device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
        label: None,
        contents: &input_bytes,
        usage: wgpu::BufferUsages::STORAGE,
    });
    let size = cases.len() as u64 * 4;
    let output = device.create_buffer(&wgpu::BufferDescriptor {
        label: None,
        size,
        usage: wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_SRC,
        mapped_at_creation: false,
    });
    let readback = device.create_buffer(&wgpu::BufferDescriptor {
        label: None,
        size,
        usage: wgpu::BufferUsages::MAP_READ | wgpu::BufferUsages::COPY_DST,
        mapped_at_creation: false,
    });
    let bind = device.create_bind_group(&wgpu::BindGroupDescriptor {
        label: None,
        layout: &pipeline.get_bind_group_layout(0),
        entries: &[
            wgpu::BindGroupEntry {
                binding: 0,
                resource: input.as_entire_binding(),
            },
            wgpu::BindGroupEntry {
                binding: 1,
                resource: output.as_entire_binding(),
            },
        ],
    });
    let mut encoder = device.create_command_encoder(&Default::default());
    {
        let mut pass = encoder.begin_compute_pass(&Default::default());
        pass.set_pipeline(&pipeline);
        pass.set_bind_group(0, &bind, &[]);
        pass.dispatch_workgroups((cases.len() as u32).div_ceil(64), 1, 1);
    }
    encoder.copy_buffer_to_buffer(&output, 0, &readback, 0, size);
    queue.submit([encoder.finish()]);
    let (tx, rx) = mpsc::sync_channel(1);
    readback.map_async(wgpu::MapMode::Read, .., move |v| {
        tx.send(v).unwrap();
    });
    device
        .poll(wgpu::PollType::Wait {
            submission_index: None,
            timeout: Some(Duration::from_secs(30)),
        })
        .unwrap();
    rx.recv_timeout(Duration::from_secs(1)).unwrap().unwrap();
    let mapped = readback.get_mapped_range(..).unwrap();
    let mut failures = Vec::new();
    for (i, bytes) in mapped.chunks_exact(4).enumerate() {
        let actual = u32::from_le_bytes(bytes.try_into().unwrap());
        let expected = oracle_q24(cases[i].0, cases[i].1);
        if actual != expected {
            failures.push((i, cases[i], actual, expected));
        }
    }
    eprintln!(
        "{} u128_q24 vectors; {} bit differences; first {:?}",
        cases.len(),
        failures.len(),
        &failures[..failures.len().min(8)]
    );
    assert!(
        failures.is_empty(),
        "production u128_q24 differs from exact u128 oracle"
    );
}
