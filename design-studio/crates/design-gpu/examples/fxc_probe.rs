//! Compile every native shader program and pipeline under the real DX12
//! compiler on this machine, reporting each failure independently instead of
//! aborting at the first pipeline.
//!
//! Run from `design-studio/`:
//!   cargo run -p futureox-design-gpu --example fxc_probe
//!
//! Environment:
//!   FXC_PROBE_COMPILER=fxc|auto|dxc|static   (default fxc)
//!   FXC_PROBE_ONLY=vector|byte|solid|area|filter|slide|all   (default all)
//!   FXC_PROBE_MODES=0,3,8,22,34,41,46,61,62,98|all  (default representative)
//!   FXC_PROBE_GENERIC=1  (also compile the all-mode fragments; very slow)
//!   FXC_PROBE_OVER=1     (also compile one byte source-over variant)
//!   FXC_PROBE_INIT=1     (time the real NativeGpu::new, then exit)
//!   FXC_PROBE_DUMP_DIR=<dir>  (default target/fxc-probe-hlsl)
//!
//! HLSL dumps use naga's default HLSL options (SM 5.1, restrict_indexing,
//! force_loop_bounding), which is what wgpu-hal's DX12 path uses for FXC.

use std::time::Instant;

use futureox_design_gpu::dx12_shader;
use futureox_design_kernel::gpu::{SOLID_BATCH_SHADER, exact_filter_shader};
use wgpu::{
    BackendOptions, Backends, BindGroupLayout, ColorTargetState, ColorWrites, ComputePipelineDescriptor,
    DeviceDescriptor, Dx12BackendOptions, Dx12Compiler, FragmentState, Instance, InstanceDescriptor,
    PipelineCompilationOptions, RenderPipelineDescriptor, RequestAdapterOptions, ShaderModuleDescriptor,
    ShaderSource, TextureFormat, VertexState,
};

fn compiler_from_env() -> Dx12Compiler {
    match std::env::var("FXC_PROBE_COMPILER").unwrap_or_else(|_| "fxc".into()).to_ascii_lowercase().as_str() {
        "auto" => Dx12Compiler::Auto,
        "dxc" => Dx12Compiler::DynamicDxc { dxc_path: "dxcompiler.dll".into() },
        "static" => Dx12Compiler::StaticDxc,
        _ => Dx12Compiler::Fxc,
    }
}

fn dump_hlsl(name: &str, source: &str) {
    let dir = std::env::var("FXC_PROBE_DUMP_DIR").unwrap_or_else(|_| "target/fxc-probe-hlsl".into());
    let module = match naga::front::wgsl::parse_str(source) {
        Ok(module) => module,
        Err(error) => {
            println!("[{name}] naga parse failed: {error}");
            return;
        }
    };
    let info = match naga::valid::Validator::new(
        naga::valid::ValidationFlags::all(),
        naga::valid::Capabilities::all(),
    )
    .validate(&module)
    {
        Ok(info) => info,
        Err(error) => {
            println!("[{name}] naga validate failed: {error}");
            return;
        }
    };
    #[cfg(target_os = "windows")]
    {
        let mut text = String::new();
        let options = naga::back::hlsl::Options {
            binding_map: naga::back::hlsl::BindingMap::default(),
            shader_model: naga::back::hlsl::ShaderModel::V5_1,
            ..Default::default()
        };
        let pipeline_options = naga::back::hlsl::PipelineOptions { entry_point: None };
        let mut writer = naga::back::hlsl::Writer::new(&mut text, &options, &pipeline_options);
        match writer.write(&module, &info, None) {
            Ok(_) => {
                let _ = std::fs::create_dir_all(&dir);
                let path = std::path::Path::new(&dir).join(format!("{name}.hlsl"));
                match std::fs::write(&path, &text) {
                    Ok(()) => println!("[{name}] HLSL dump {} bytes -> {}", text.len(), path.display()),
                    Err(error) => println!("[{name}] HLSL dump write failed: {error}"),
                }
            }
            Err(error) => println!("[{name}] HLSL dump skipped: {error:?} (override constants are specialized per pipeline)"),
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (&dir, &module, &info);
        println!("[{name}] HLSL dump skipped on non-Windows host");
    }
}

async fn compile_render(
    device: &wgpu::Device,
    label: &str,
    source: &str,
    vertex: &str,
    fragment: &str,
    format: TextureFormat,
    over: bool,
    mode: Option<f64>,
) -> bool {
    let module = device.create_shader_module(ShaderModuleDescriptor {
        label: Some(label),
        source: ShaderSource::Wgsl(source.into()),
    });
    let scope = device.push_error_scope(wgpu::ErrorFilter::Validation);
    let started = Instant::now();
    let targets = [Some(ColorTargetState {
        format,
        blend: over.then_some(wgpu::BlendState::PREMULTIPLIED_ALPHA_BLENDING),
        write_mask: ColorWrites::ALL,
    })];
    let constants = mode.map(|mode| [("COMPOSITOR_MODE", mode)]);
    let _pipeline = device.create_render_pipeline(&RenderPipelineDescriptor {
        label: Some(label),
        layout: None::<&wgpu::PipelineLayout>,
        vertex: VertexState {
            module: &module,
            entry_point: Some(vertex),
            compilation_options: PipelineCompilationOptions::default(),
            buffers: &[],
        },
        fragment: Some(FragmentState {
            module: &module,
            entry_point: Some(fragment),
            compilation_options: PipelineCompilationOptions {
                constants: constants.as_ref().map_or(&[], |c| c.as_slice()),
                ..Default::default()
            },
            targets: &targets,
        }),
        primitive: Default::default(),
        depth_stencil: None,
        multisample: Default::default(),
        multiview_mask: None,
        cache: None,
    });
    let elapsed = started.elapsed();
    match scope.pop().await {
        Some(error) => {
            println!("[{label}] FAILED in {elapsed:?}:\n{error}");
            false
        }
        None => {
            println!("[{label}] ok in {elapsed:?}");
            true
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn compile_render_solid(
    device: &wgpu::Device,
    layout: &BindGroupLayout,
    solid_layout: &BindGroupLayout,
    label: &str,
    source: &str,
    vertex: &str,
    fragment: &str,
    format: TextureFormat,
) -> bool {
    let module = device.create_shader_module(ShaderModuleDescriptor {
        label: Some(label),
        source: ShaderSource::Wgsl(source.into()),
    });
    let pipeline_layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
        label: Some(label),
        bind_group_layouts: &[Some(layout), Some(solid_layout)],
        ..Default::default()
    });
    let scope = device.push_error_scope(wgpu::ErrorFilter::Validation);
    let started = Instant::now();
    let targets = [Some(ColorTargetState {
        format,
        blend: None,
        write_mask: ColorWrites::ALL,
    })];
    let _pipeline = device.create_render_pipeline(&RenderPipelineDescriptor {
        label: Some(label),
        layout: Some(&pipeline_layout),
        vertex: VertexState {
            module: &module,
            entry_point: Some(vertex),
            compilation_options: PipelineCompilationOptions::default(),
            buffers: &[],
        },
        fragment: Some(FragmentState {
            module: &module,
            entry_point: Some(fragment),
            compilation_options: PipelineCompilationOptions::default(),
            targets: &targets,
        }),
        primitive: Default::default(),
        depth_stencil: None,
        multisample: Default::default(),
        multiview_mask: None,
        cache: None,
    });
    let elapsed = started.elapsed();
    match scope.pop().await {
        Some(error) => {
            println!("[{label}] FAILED in {elapsed:?}:\n{error}");
            false
        }
        None => {
            println!("[{label}] ok in {elapsed:?}");
            true
        }
    }
}

async fn compile_compute(device: &wgpu::Device, label: &str, source: &str, entry: &str) -> bool {
    let module = device.create_shader_module(ShaderModuleDescriptor {
        label: Some(label),
        source: ShaderSource::Wgsl(source.into()),
    });
    let scope = device.push_error_scope(wgpu::ErrorFilter::Validation);
    let started = Instant::now();
    let _pipeline = device.create_compute_pipeline(&ComputePipelineDescriptor {
        label: Some(label),
        layout: None,
        module: &module,
        entry_point: Some(entry),
        compilation_options: PipelineCompilationOptions::default(),
        cache: None,
    });
    let elapsed = started.elapsed();
    match scope.pop().await {
        Some(error) => {
            println!("[{label}] FAILED in {elapsed:?}:\n{error}");
            false
        }
        None => {
            println!("[{label}] ok in {elapsed:?}");
            true
        }
    }
}

fn probe_modes() -> Vec<u32> {
    let raw = std::env::var("FXC_PROBE_MODES")
        .unwrap_or_else(|_| "0,3,8,22,34,41,46,61,62,98".into());
    if raw.trim().eq_ignore_ascii_case("all") {
        return (0..=98).collect();
    }
    raw.split(',')
        .filter_map(|part| part.trim().parse::<u32>().ok())
        .filter(|mode| *mode <= 98)
        .collect()
}

fn main() {
    let only = std::env::var("FXC_PROBE_ONLY").unwrap_or_else(|_| "all".into());
    let want = |name: &str| only == "all" || only == name;
    let compiler = compiler_from_env();

    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("tokio runtime")
        .block_on(run(compiler, &want));
}

async fn run(compiler: Dx12Compiler, want: &dyn Fn(&str) -> bool) {
    if std::env::var("FXC_PROBE_INIT").as_deref() == Ok("1") {
        let started = Instant::now();
        match futureox_design_gpu::NativeGpu::new(futureox_design_gpu::Backends::DX12).await {
            Ok(gpu) => println!(
                "NativeGpu::new ok in {:?}: {:?}",
                started.elapsed(),
                gpu.description()
            ),
            Err(error) => {
                println!("NativeGpu::new FAILED in {:?}: {error}", started.elapsed());
                std::process::exit(1);
            }
        }
        return;
    }
    let instance = Instance::new(InstanceDescriptor {
        backends: Backends::DX12,
        backend_options: BackendOptions {
            dx12: Dx12BackendOptions { shader_compiler: compiler.clone(), ..Default::default() },
            ..Default::default()
        },
        ..InstanceDescriptor::new_without_display_handle()
    });
    let adapter = instance
        .request_adapter(&RequestAdapterOptions {
            power_preference: wgpu::PowerPreference::HighPerformance,
            force_fallback_adapter: false,
            compatible_surface: None,
            ..Default::default()
        })
        .await
        .expect("DX12 adapter");
    let info = adapter.get_info();
    println!("adapter: {} backend={:?} type={:?}", info.name, info.backend, info.device_type);
    println!("compiler: {compiler:?}");
    let (device, _queue) = adapter
        .request_device(&DeviceDescriptor {
            label: Some("fxc probe"),
            ..Default::default()
        })
        .await
        .expect("DX12 device");

    let shaders = dx12_shader::sources().expect("compose DX12 shaders");
    let vector_shader = shaders.vector.as_str();
    let byte_shader = shaders.byte_vector.as_str();
    let area_shader = shaders.area.as_str();

    // Dump HLSL first: it does not touch the GPU.
    for (name, source) in [
        ("vector", vector_shader),
        ("byte", byte_shader),
        ("solid", SOLID_BATCH_SHADER),
        ("area", area_shader),
        ("filter", &exact_filter_shader()),
        ("slide", include_str!("../../design-gpu-packet/shaders/slide-blur.wgsl")),
    ] {
        if want(name) {
            dump_hlsl(name, source);
        }
    }

    let layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
        label: Some("probe inputs"),
        entries: &[
            wgpu::BindGroupLayoutEntry {
                binding: 0,
                visibility: wgpu::ShaderStages::VERTEX_FRAGMENT,
                ty: wgpu::BindingType::Buffer {
                    ty: wgpu::BufferBindingType::Uniform,
                    has_dynamic_offset: true,
                    min_binding_size: std::num::NonZeroU64::new(1024),
                },
                count: None,
            },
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
            wgpu::BindGroupLayoutEntry {
                binding: 1,
                visibility: wgpu::ShaderStages::FRAGMENT,
                ty: wgpu::BindingType::Texture {
                    sample_type: wgpu::TextureSampleType::Float { filterable: false },
                    view_dimension: wgpu::TextureViewDimension::D2,
                    multisampled: false,
                },
                count: None,
            },
            wgpu::BindGroupLayoutEntry {
                binding: 2,
                visibility: wgpu::ShaderStages::FRAGMENT,
                ty: wgpu::BindingType::Texture {
                    sample_type: wgpu::TextureSampleType::Float { filterable: false },
                    view_dimension: wgpu::TextureViewDimension::D2,
                    multisampled: false,
                },
                count: None,
            },
            wgpu::BindGroupLayoutEntry {
                binding: 3,
                visibility: wgpu::ShaderStages::FRAGMENT,
                ty: wgpu::BindingType::Texture {
                    sample_type: wgpu::TextureSampleType::Float { filterable: false },
                    view_dimension: wgpu::TextureViewDimension::D2,
                    multisampled: false,
                },
                count: None,
            },
            wgpu::BindGroupLayoutEntry {
                binding: 5,
                visibility: wgpu::ShaderStages::FRAGMENT,
                ty: wgpu::BindingType::Texture {
                    sample_type: wgpu::TextureSampleType::Float { filterable: false },
                    view_dimension: wgpu::TextureViewDimension::D2,
                    multisampled: false,
                },
                count: None,
            },
        ],
    });
    let solid_layout = device.create_bind_group_layout(&wgpu::BindGroupLayoutDescriptor {
        label: Some("probe solid"),
        entries: &[wgpu::BindGroupLayoutEntry {
            binding: 0,
            visibility: wgpu::ShaderStages::VERTEX_FRAGMENT,
            ty: wgpu::BindingType::Buffer {
                ty: wgpu::BufferBindingType::Storage { read_only: true },
                has_dynamic_offset: false,
                min_binding_size: std::num::NonZeroU64::new(80),
            },
            count: None,
        }],
    });

    let mut ok = 0usize;
    let mut failed = 0usize;
    let mut record = |passed: bool| {
        if passed { ok += 1 } else { failed += 1 }
    };

    let modes = probe_modes();
    if want("vector") {
        for &mode in &modes {
            record(compile_render(&device, &format!("float-paint-{mode}"), vector_shader, "quad", "fragment", TextureFormat::Rgba32Float, false, Some(mode as f64)).await);
        }
    }
    if want("byte") {
        for &mode in &modes {
            record(compile_render(&device, &format!("byte-{mode}"), byte_shader, "quad", "fragment", TextureFormat::Rgba8Unorm, false, Some(mode as f64)).await);
        }
        if std::env::var("FXC_PROBE_OVER").as_deref() == Ok("1") {
            record(compile_render(&device, "byte-3-over", byte_shader, "quad", "fragment", TextureFormat::Rgba8Unorm, true, Some(3.)).await);
        }
    }
    if want("solid") {
        record(compile_render_solid(&device, &layout, &solid_layout, "solid", SOLID_BATCH_SHADER, "solidQuad", "solidFragment", TextureFormat::Rgba8Unorm).await);
        record(compile_render_solid(&device, &layout, &solid_layout, "solid-over", SOLID_BATCH_SHADER, "solidQuad", "solidFragment", TextureFormat::Rgba8Unorm).await);
    }
    if want("area") {
        record(compile_render(&device, "area", area_shader, "areaQuad", "areaFragment", TextureFormat::Rgba32Float, false, None).await);
        record(compile_render(&device, "byte-area", area_shader, "areaQuad", "areaFragment", TextureFormat::Rgba8Unorm, false, None).await);
    }
    if want("filter") {
        let filter = exact_filter_shader();
        record(compile_render(&device, "filter", &filter, "quad", "fragment", TextureFormat::Rgba32Float, false, None).await);
    }
    if want("slide") {
        record(compile_compute(&device, "slide", include_str!("../../design-gpu-packet/shaders/slide-blur.wgsl"), "slideBox").await);
    }
    if std::env::var("FXC_PROBE_GENERIC").as_deref() == Ok("1") {
        record(compile_render(&device, "generic-byte-paint", byte_shader, "quad", "fragment", TextureFormat::Rgba8Unorm, false, None).await);
        record(compile_render(&device, "generic-float-paint", vector_shader, "quad", "fragment", TextureFormat::Rgba32Float, false, None).await);
    }

    println!("summary: {ok} ok, {failed} failed");
    if failed != 0 {
        std::process::exit(1);
    }
}