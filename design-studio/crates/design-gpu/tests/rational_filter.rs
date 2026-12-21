//! Execute the shared production integer filter against independent rational integration.
use futureox_design_kernel::rational_filter::RationalKernel;
use std::{sync::mpsc, time::Duration};
use wgpu::util::DeviceExt;

#[tokio::test]
#[cfg_attr(not(feature = "hardware-tests"), ignore = "requires a real GPU")]
async fn shader_rational_filter_matches_exact_oracle() {
    let corpus: serde_json::Value = serde_json::from_str(include_str!(
        "../../../../testing/fixtures/design/filter-vectors.json"
    ))
    .unwrap();
    let mut rows = corpus["cases"].as_array().unwrap().clone();
    // Add deterministic finite, subnormal, signed-zero, NaN and infinity rows.
    // Finite expected bits come from the independent arbitrary-precision
    // RationalKernel::convolve oracle; nonfinite values follow the production
    // ordered canonical-NaN rule (first nonfinite tap in -reach..reach order).
    let mut seed = 0x6a09_e667_u32;
    let mut next = || {
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        seed
    };
    for radius in [
        3.5_f64,
        12.375,
        33.755_231_768_841_58,
        38.259_487_152_099_61,
        48.123_456_789_012_3,
    ] {
        let kernel = RationalKernel::tent(radius).unwrap();
        let reach = kernel.reach();
        let taps = reach * 2 + 1;
        let radius_bits = format!("{:016x}", radius.to_bits());
        let mut push = |values: Vec<u32>, expected: u32| {
            rows.push(serde_json::json!({
                "kind": "tent",
                "radiusBits": radius_bits,
                "values": values.iter().map(|&v| u64::from(v)).collect::<Vec<_>>(),
                "expected": u64::from(expected),
            }));
        };
        for case in 0..8 {
            let mut values = Vec::with_capacity(taps);
            let mut floats = Vec::with_capacity(taps);
            for tap in 0..taps {
                let bits = match (case + tap) % 7 {
                    0 => 0,
                    1 => 0x8000_0000,
                    2 => next() & 0x007f_ffff,
                    _ => {
                        let exponent = (next() % 255) << 23;
                        (next() & 0x8000_0000) | exponent | (next() & 0x007f_ffff)
                    }
                };
                values.push(bits);
                floats.push(f32::from_bits(bits));
            }
            let expected = kernel.convolve(&floats).unwrap().to_bits();
            push(values, expected);
        }
        let special = [
            0x7fc1_2345_u32,
            0x7f80_0001,
            0xffc0_abcd,
            0x7f80_0000,
            0xff80_0000,
            0xffc1_1234,
        ];
        for &(first, second) in &[
            (0, taps - 1),
            (reach, taps - 1),
            (taps - 1, 0),
            (reach + 1, reach - 1),
            (1, 5),
        ] {
            let mut values = vec![0x3f80_0000_u32; taps];
            values[first % taps] = special[(first + reach) % special.len()];
            values[second % taps] = special[(second + reach + 1) % special.len()];
            let mut expected = 0_u32;
            for &bits in &values {
                if (bits >> 23) & 255 == 255 {
                    expected = (bits & 0x7f_ffff) | 0x7fc0_0000;
                    break;
                }
            }
            push(values, expected);
        }
    }
    let mut words = vec![0_u32; rows.len() * 4];
    for (index, row) in rows.iter().enumerate() {
        let radius =
            f64::from_bits(u64::from_str_radix(row["radiusBits"].as_str().unwrap(), 16).unwrap());
        let kernel = if row["kind"] == "box" {
            RationalKernel::uniform_box(radius as u32)
        } else {
            RationalKernel::tent(radius)
        }
        .unwrap();
        words[index * 4] = words.len() as u32;
        words.extend(
            kernel
                .encoded()
                .chunks_exact(4)
                .map(|p| u32::from_le_bytes(p.try_into().unwrap())),
        );
        words[index * 4 + 1] = words.len() as u32;
        words[index * 4 + 2] = kernel.reach() as u32;
        words.extend(
            row["values"]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_u64().unwrap() as u32),
        );
    }
    let input: Vec<u8> = words.into_iter().flat_map(u32::to_le_bytes).collect();
    let sampling = include_str!("../../design-gpu-packet/shaders/sampling.wgsl");
    let rational = include_str!("../../design-gpu-packet/shaders/rational-filter.wgsl");
    let shader = format!(
        "{}\n{}\n{}",
        sampling.split("fn bsParts").next().unwrap(),
        r#"
@group(0) @binding(0) var<storage,read> inputs:array<u32>;
@group(0) @binding(1) var<storage,read_write> outputs:array<u32>;
var<private> caseIndex:u32;
fn rfLoad(index:u32)->u32{return inputs[inputs[caseIndex*4u]+index];}
fn rfDimensions()->vec2<u32>{return vec2<u32>(1u,1u);}
fn rfPoint(index:u32,dimensions:vec2<u32>)->vec2<i32>{return vec2<i32>(i32(index),0);}
fn rfNextPoint(point:vec2<i32>,dimensions:vec2<u32>)->vec2<i32>{return point+vec2<i32>(1,0);}
fn rfLoadPoint(point:vec2<i32>)->u32{return inputs[inputs[caseIndex*4u]+u32(point.x)];}
fn rfLoadAt(index:u32,dimensions:vec2<u32>)->u32{return inputs[inputs[caseIndex*4u]+index];}
fn rfSource(p:vec2<f32>)->vec4<f32>{let index=u32(i32(p.x)+i32(inputs[caseIndex*4u+2u]));return vec4<f32>(bitcast<f32>(inputs[inputs[caseIndex*4u+1u]+index]));}
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id:vec3<u32>){
 if(id.x>=arrayLength(&outputs)){return;}caseIndex=id.x;
 outputs[id.x]=bitcast<u32>(rfChannel(vec2<f32>(0),vec2<f32>(1,0),0u));
}
"#,
        &rational[rational.find("fn rfChannel").unwrap()..]
    );
    let instance = wgpu::Instance::new(wgpu::InstanceDescriptor {
        backends: wgpu::Backends::PRIMARY,
        ..wgpu::InstanceDescriptor::new_without_display_handle()
    });
    let adapter = instance.request_adapter(&Default::default()).await.unwrap();
    eprintln!("Sampling adapter: {:?}", adapter.get_info());
    let (device, queue) = adapter.request_device(&Default::default()).await.unwrap();
    let module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
        label: Some("Production rational filter oracle"),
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
        let expected = rows[i]["expected"].as_u64().unwrap() as u32;
        if actual != expected {
            failures.push(serde_json::json!({"index":i,"input":rows[i],"actual":actual}));
        }
    }
    eprintln!(
        "{} filter vectors; {} bit differences; first {:?}",
        rows.len(),
        failures.len(),
        &failures[..failures.len().min(8)]
    );
    assert!(
        failures.is_empty(),
        "production rational filter differs from exact oracle"
    );
}

#[tokio::test]
#[cfg_attr(not(feature = "hardware-tests"), ignore = "requires a real GPU")]
async fn shader_certified_rational_matches_certified_fixture_and_declines_nonfinite() {
    let corpus: serde_json::Value = serde_json::from_str(include_str!(
        "../../../../testing/fixtures/design/certified-filter-vectors.json"
    ))
    .unwrap();
    let kernels = corpus["kernels"].as_array().unwrap();
    let mut packets = Vec::with_capacity(kernels.len());
    for kernel in kernels {
        let radius = f64::from_bits(
            u64::from_str_radix(kernel["radiusBits"].as_str().unwrap(), 16).unwrap(),
        );
        let built = if kernel["kind"] == "box" {
            RationalKernel::uniform_box(radius as u32)
        } else {
            RationalKernel::tent(radius)
        }
        .unwrap();
        packets.push(
            built
                .certified_encoded()
                .chunks_exact(4)
                .map(|chunk| u32::from_le_bytes(chunk.try_into().unwrap()))
                .collect::<Vec<_>>(),
        );
    }
    let mut rows: Vec<(u32, Vec<u32>, u64, bool)> = corpus["cases"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| {
            (
                row["kernel"].as_u64().unwrap() as u32,
                row["values"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .map(|value| value.as_u64().unwrap() as u32)
                    .collect(),
                row["expected"].as_u64().unwrap(),
                false,
            )
        })
        .collect();
    let half = kernels
        .iter()
        .position(|kernel| kernel["kind"] == "tent" && kernel["radiusBits"] == "3fe0000000000000")
        .unwrap() as u32;
    for value in [0x7fc0_0000_u32, 0x7f80_0000, 0xff80_0000] {
        rows.push((half, vec![0, value, 0], 0, true));
    }
    let mut words = vec![0_u32; rows.len() * 4];
    for (index, (kernel, values, _, _)) in rows.iter().enumerate() {
        words[index * 4] = words.len() as u32;
        words.extend_from_slice(&packets[*kernel as usize]);
        words[index * 4 + 1] = words.len() as u32;
        words[index * 4 + 2] = ((values.len() - 1) / 2) as u32;
        words.extend_from_slice(values);
    }
    let input: Vec<u8> = words.into_iter().flat_map(u32::to_le_bytes).collect();
    let sampling = include_str!("../../design-gpu-packet/shaders/sampling.wgsl");
    let certified = include_str!("../../design-gpu-packet/shaders/certified-rational.wgsl");
    let shader = format!(
        "{}\n{}\n{}",
        sampling.split("fn bsParts").next().unwrap(),
        r#"
@group(0) @binding(0) var<storage,read> inputs:array<u32>;
@group(0) @binding(1) var<storage,read_write> outputs:array<u32>;
var<private> caseIndex:u32;
fn rfCertifiedDimensions()->vec2<u32>{return vec2<u32>(1u,1u);}
fn rfCertifiedLoad(index:u32,dimensions:vec2<u32>)->u32{return inputs[inputs[caseIndex*4u]+index];}
fn rfCertifiedSource(p:vec2<f32>)->vec4<f32>{let at=u32(i32(p.x)+i32(inputs[caseIndex*4u+2u]));return vec4<f32>(bitcast<f32>(inputs[inputs[caseIndex*4u+1u]+at]));}
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id:vec3<u32>){
 if(id.x>=arrayLength(&outputs)/2u){return;}caseIndex=id.x;
 let value=rfCertifiedChannel(vec2<f32>(0),vec2<f32>(1,0),0u);
 outputs[id.x*2u]=value.x;outputs[id.x*2u+1u]=value.y;
}
"#,
        &certified[certified.find("fn cfAdd").unwrap()..]
    );
    let instance = wgpu::Instance::new(wgpu::InstanceDescriptor {
        backends: wgpu::Backends::PRIMARY,
        ..wgpu::InstanceDescriptor::new_without_display_handle()
    });
    let adapter = instance.request_adapter(&Default::default()).await.unwrap();
    let (device, queue) = adapter.request_device(&Default::default()).await.unwrap();
    let module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
        label: Some("Production certified filter oracle"),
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
    let size = rows.len() as u64 * 8;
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
    readback.map_async(wgpu::MapMode::Read, .., move |result| {
        tx.send(result).unwrap();
    });
    device
        .poll(wgpu::PollType::Wait {
            submission_index: None,
            timeout: Some(Duration::from_secs(30)),
        })
        .unwrap();
    rx.recv_timeout(Duration::from_secs(1)).unwrap().unwrap();
    let mapped = readback.get_mapped_range(..).unwrap();
    let words: Vec<u32> = mapped
        .chunks_exact(4)
        .map(|chunk| u32::from_le_bytes(chunk.try_into().unwrap()))
        .collect();
    let mut accepted = 0_usize;
    let mut declined = 0_usize;
    let mut failures = Vec::new();
    for (index, (_, _, expected, must_decline)) in rows.iter().enumerate() {
        let bits = words[index * 2];
        let flag = words[index * 2 + 1];
        if flag == 1 {
            accepted += 1;
        } else if flag == 0 {
            declined += 1;
        }
        if flag > 1 || (*must_decline && flag != 0) || (flag == 1 && u64::from(bits) != *expected) {
            failures.push(
                serde_json::json!({"index":index,"actual":bits,"flag":flag,"expected":expected}),
            );
        }
    }
    eprintln!(
        "{} certified vectors; {accepted} accepted; {declined} declined; {} failures; first {:?}",
        rows.len(),
        failures.len(),
        &failures[..failures.len().min(8)]
    );
    assert!(
        failures.is_empty(),
        "production certified rational differs from certified oracle"
    );
    assert!(
        accepted > 50 && declined > 0,
        "certified fixture must exercise both accept and decline"
    );
}
