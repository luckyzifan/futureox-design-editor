//! Compare the selected FXC program to the shared WGSL and host IEEE f32.
use super::sources;
use std::{sync::mpsc, time::Duration};
use wgpu::util::{DeviceExt, DownloadBuffer};

fn probe() -> String {
    let (fxc, _, _) = sources(true, Some("fxc"), false).unwrap();
    let reference = crate::dx12_shader::sources().unwrap().vector;
    let common = &reference
        [reference.find("fn wideMultiply(").unwrap()..reference.find("fn addRN4(").unwrap()];
    let optimized =
        &fxc.float[fxc.float.find("fn fxcJam(").unwrap()..fxc.float.find("fn addRN4(").unwrap()];
    let original = common
        .replace("addRN(", "refAdd(")
        .replace("mulRN(", "refMul(");
    format!(
        "{original}\n{optimized}\n{}",
        r#"
@group(0) @binding(0) var<storage,read> inputs:array<vec2<u32>>;
@group(0) @binding(1) var<storage,read_write> outputs:array<vec4<u32>>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id:vec3<u32>){
 if(id.x>=arrayLength(&inputs)){return;}
 let p=bitcast<vec2<f32>>(inputs[id.x]);
 outputs[id.x]=bitcast<vec4<u32>>(vec4<f32>(
  addRN(p.x,p.y),mulRN(p.x,p.y),refAdd(p.x,p.y),refMul(p.x,p.y)));
}"#
    )
}

#[test]
fn rounding_is_scoped_to_fxc_float() {
    let (fxc, _, _) = sources(true, Some("fxc"), false).unwrap();
    assert!(fxc.float.contains("fn fxcPack("));
    assert!(!fxc.byte.contains("fn fxcPack("));
    let pass = super::specialize(&fxc.float, 26, 26).unwrap();
    let shader = super::reachable::paint_source(&pass).unwrap();
    assert!(shader.contains("fn fxcBackdrop("));
    assert!(!fxc.byte.contains("fn fxcBackdrop("));
    super::tests::validate(&shader);
    for (dx12, compiler) in [(true, Some("dynamic-dxc")), (false, None)] {
        assert!(
            !sources(dx12, compiler, false)
                .unwrap()
                .0
                .float
                .contains("fn fxcPack(")
        );
    }
    super::tests::validate(&probe());
}

fn pairs() -> Vec<[u32; 2]> {
    let edges = [
        0, 1, 2, 3, 0x3fffff, 0x7ffffe, 0x7fffff, 0x800000, 0x800001, 0x33000000, 0x33800000,
        0x3effffff, 0x3f000000, 0x3f7fffff, 0x3f800000, 0x3f800001, 0x40000000, 0x7f7fffff,
        0x7f800000, 0x7fc01234,
    ];
    let signed = edges
        .into_iter()
        .flat_map(|v| [v, v | 0x80000000])
        .collect::<Vec<_>>();
    let mut data = Vec::new();
    for &x in &signed {
        for &y in &signed {
            data.push([x, y]);
        }
    }
    let mut seed = 0x15d5c92au32;
    let mut next = || {
        seed ^= seed << 13;
        seed ^= seed >> 17;
        seed ^= seed << 5;
        seed
    };
    for _ in 0..65536 {
        let a = next();
        data.push([a, next()]);
        data.push([a, (a ^ 0x80000000).wrapping_add(1)]);
    }
    data
}

#[tokio::test]
#[ignore = "requires a physical Windows DX12 adapter and FXC"]
async fn exact_fxc_binary32_on_hardware() {
    let mut descriptor = wgpu::InstanceDescriptor::new_without_display_handle();
    descriptor.backends = wgpu::Backends::DX12;
    descriptor.backend_options.dx12.shader_compiler = wgpu::Dx12Compiler::Fxc;
    let instance = wgpu::Instance::new(descriptor);
    let preference = std::env::var("CORE_GPU_PREFERENCE").unwrap();
    let adapter = instance
        .enumerate_adapters(wgpu::Backends::DX12)
        .await
        .into_iter()
        .find(|a| match preference.as_str() {
            "discrete" => a.get_info().device_type == wgpu::DeviceType::DiscreteGpu,
            "integrated" => a.get_info().device_type == wgpu::DeviceType::IntegratedGpu,
            _ => false,
        })
        .expect("requested hardware adapter");
    let (device, queue) = adapter.request_device(&Default::default()).await.unwrap();
    let module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
        label: None,
        source: wgpu::ShaderSource::Wgsl(probe().into()),
    });
    let pipeline = device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
        label: None,
        layout: None,
        module: &module,
        entry_point: Some("main"),
        compilation_options: Default::default(),
        cache: None,
    });
    let cases = pairs();
    let input = device.create_buffer_init(&wgpu::util::BufferInitDescriptor {
        label: None,
        contents: &cases
            .iter()
            .flatten()
            .flat_map(|v| v.to_le_bytes())
            .collect::<Vec<_>>(),
        usage: wgpu::BufferUsages::STORAGE,
    });
    let output = device.create_buffer(&wgpu::BufferDescriptor {
        label: None,
        size: cases.len() as u64 * 16,
        usage: wgpu::BufferUsages::STORAGE | wgpu::BufferUsages::COPY_SRC,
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
    queue.submit([encoder.finish()]);
    let (tx, rx) = mpsc::sync_channel(1);
    DownloadBuffer::read_buffer(&device, &queue, &output.slice(..), move |v| {
        tx.send(v).unwrap()
    });
    device
        .poll(wgpu::PollType::Wait {
            submission_index: None,
            timeout: Some(Duration::from_secs(30)),
        })
        .unwrap();
    let bytes = rx.recv_timeout(Duration::from_secs(1)).unwrap().unwrap();
    assert_eq!(bytes.len(), cases.len() * 16);
    for (row, bits) in bytes.chunks_exact(16).zip(&cases) {
        let [a, b] = bits.map(f32::from_bits);
        let read = |i: usize| u32::from_le_bytes(row[i..i + 4].try_into().unwrap());
        for (offset, cpu) in [(0, a + b), (4, a * b)] {
            let actual = read(offset);
            if a.is_finite() && b.is_finite() {
                assert_eq!(actual, cpu.to_bits(), "CPU op {offset}, {bits:x?}");
            }
            // FXC can fold the old zero-product bitcast to positive zero.
            // Require the CPU sign above, even for an exact negative zero.
            let old_zero = offset == 4
                && (a == 0. || b == 0.)
                && cpu.to_bits() == (-0_f32).to_bits()
                && read(12) == 0;
            if !old_zero {
                assert_eq!(actual, read(offset + 8), "WGSL op {offset}, {bits:x?}");
            }
        }
    }
    println!("{preference} FXC pairs={}", cases.len());
}

#[tokio::test]
#[ignore = "requires a physical Windows adapter with Vulkan and DX12"]
async fn managed_texture_phase_matches_cpu_before_presentation() {
    for backend in [wgpu::Backends::VULKAN, wgpu::Backends::DX12] {
        compare_material_phase(backend).await;
    }
}

async fn compare_material_phase(backend: wgpu::Backends) {
    use crate::NativeGpu;
    use futureox_design_kernel::{Engine, RenderOptions};
    use serde_json::json;
    let preference = std::env::var("CORE_GPU_PREFERENCE").unwrap();
    let mut gpu = NativeGpu::new(backend).await.unwrap();
    assert_eq!(
        gpu.description.device_type.to_lowercase(),
        format!("{preference}gpu")
    );
    let mut doc: serde_json::Value = serde_json::from_str(include_str!(
        "../../../../../../testing/fixtures/design/material-api-document.json"
    ))
    .unwrap();
    doc["rasterProfile"] = json!("figma");
    doc["colorManagement"] =
        json!({"documentSpace":"srgb","referenceWhiteNits":203,"peakLuminanceNits":1000});
    let options: RenderOptions = serde_json::from_value(json!({
        "pageId": doc["pages"][0]["id"], "width":263, "height":129,
        "rasterProfile":"figma", "view":{"x":13.5,"y":12.25,"zoom":2.75}
    }))
    .unwrap();
    // Reuse the same device: a cached pipeline must still receive each
    // draw's spectrum, including both sides of the single-ray threshold.
    for dispersion in [Some(0.3), Some(0.), Some(0.001), Some(1.), None] {
        let layer = doc["nodes"]
            .as_object_mut()
            .unwrap()
            .values_mut()
            .next()
            .unwrap();
        assert_eq!(layer["effects"][0]["kind"], "glass");
        assert_eq!(layer["effects"][1]["kind"], "texture");
        if let Some(value) = dispersion {
            layer["effects"][0]["glass"]["dispersion"] = json!(value);
        } else {
            layer["effects"].as_array_mut().unwrap().remove(0);
        }
        let mut engine = Engine::new();
        engine.load_document(&doc.to_string()).unwrap();
        let cpu = engine.render_linear(&options).unwrap();
        let actual = gpu
            .render(&engine.compile_gpu(&options).unwrap())
            .unwrap()
            .linear
            .unwrap();
        assert_eq!(actual.len(), cpu.len() * 4);
        let different = cpu
            .iter()
            .flat_map(|p| p.0)
            .zip(actual)
            .filter(|(a, b)| a.to_bits() != b.to_bits())
            .count();
        assert_eq!(different, 0, "dispersion={dispersion:?}");
    }
}

#[tokio::test]
#[ignore = "requires a physical Windows DX12 adapter and FXC"]
async fn backdrop_keeps_mask_and_plane_order() {
    use crate::{NativeGpu, device::Frame};
    use futureox_design_kernel::math::Rect;
    let gpu = NativeGpu::new(wgpu::Backends::DX12).await.unwrap();
    let preference = std::env::var("CORE_GPU_PREFERENCE").unwrap();
    assert_eq!(
        gpu.description.device_type.to_lowercase(),
        format!("{preference}gpu")
    );
    assert_eq!(gpu.description.shader_compiler.as_deref(), Some("fxc"));
    let mut frame = Frame::new(&gpu, &[], None, true, false);
    let rect = Rect::new(0, 0, 1, 1);
    let values = [
        [0.7_f32, -2., 32768., 1.],
        [0.3, 3., 0.001, 0.375],
        [-0.1, 1.25, -32768., 0.6],
        [0.9, -1.125, 0.001, 0.3],
    ];
    let inputs = values.map(|pixel| frame.upload_parameters(rect, &pixel).unwrap());
    for (single, mask) in [(true, false), (true, true), (false, false)] {
        let out = frame
            .run(26., rect, &inputs, |u| {
                u[53] = f32::from(single);
                u[55] = f32::from(mask);
            })
            .unwrap();
        let bytes = frame.read_surface_rect(out, rect).unwrap();
        assert_eq!(bytes.len(), 16);
        for (i, word) in bytes.chunks_exact(4).enumerate() {
            let expected = if mask {
                values[0][i] * (values[1][3] * values[1][3])
            } else if single {
                values[0][i]
            } else {
                let [a, b, c, d] = values.map(|v| v[i] * 0.25);
                ((a + b) + c) + d
            };
            assert_eq!(word, expected.to_le_bytes());
        }
    }
}
