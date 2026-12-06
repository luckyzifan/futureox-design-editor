//! Step-isolated native GPU bring-up probe.
//!
//! `design-render` initialises the whole native stack in one call, so a driver
//! that blocks inside adapter enumeration or device creation leaves no trace.
//! This probe runs those stages separately, printing a timestamped line before
//! each blocking call and a heartbeat while it is in flight. Run it under an
//! external timeout; the last printed stage is the blocked one.
//!
//! Usage:
//!   cargo run -p futureox-design-gpu --example gpu_probe -- <args>
//!
//!   --backends dx12|vulkan|auto|primary   (default auto = DX12|VULKAN)
//!   --step instance|enumerate|adapter|device|pipeline|all  (default all)
//!   --power high|low|none                 (default high)
//!   --name <substring>                    filter adapters by name
//!   --fallback                            allow force_fallback_adapter
//!   --shader <path>                       compile a WGSL file instead of the
//!                                         built-in trivial probe shader
#![forbid(unsafe_code)]

use std::{
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
    time::Instant,
};

static STAGE: AtomicUsize = AtomicUsize::new(0);
static START: std::sync::OnceLock<Instant> = std::sync::OnceLock::new();

fn elapsed_ms() -> u128 {
    START.get().map(|start| start.elapsed().as_millis()).unwrap_or(0)
}
const STAGES: &[&str] = &[
    "start",
    "instance-new",
    "enumerate-adapters",
    "request-adapter",
    "request-device",
    "create-shader-module",
    "create-render-pipeline",
    "create-compute-pipeline",
    "done",
];

fn stage(index: usize, detail: &str) {
    STAGE.store(index, Ordering::SeqCst);
    println!("[t={:>6}ms] stage={:<22} {}", elapsed_ms(), STAGES[index], detail);
}

fn start_heartbeat() {
    std::thread::spawn(|| {
        let mut last = 0;
        loop {
            std::thread::sleep(std::time::Duration::from_secs(2));
            let now = STAGE.load(Ordering::SeqCst);
            if now != last {
                last = now;
                continue;
            }
            println!(
                "[t={:>6}ms] heartbeat: still inside {} (>={}s)",
                elapsed_ms(),
                STAGES[now],
                (elapsed_ms() / 1000).max(2)
            );
            use std::io::Write;
            let _ = std::io::stdout().flush();
        }
    });
}

struct Args {
    backends: wgpu::Backends,
    step: String,
    power: wgpu::PowerPreference,
    name: Option<String>,
    fallback: bool,
    shader: Option<String>,
}

fn parse_args() -> Args {
    let mut backends = wgpu::Backends::DX12 | wgpu::Backends::VULKAN;
    let mut step = "all".to_owned();
    let mut power = wgpu::PowerPreference::HighPerformance;
    let mut name = None;
    let mut fallback = false;
    let mut shader = None;
    let mut args = std::env::args().skip(1);
    while let Some(key) = args.next() {
        let mut value = || args.next().expect("missing value");
        match key.as_str() {
            "--backends" => {
                backends = match value().as_str() {
                    "dx12" => wgpu::Backends::DX12,
                    "vulkan" => wgpu::Backends::VULKAN,
                    "auto" | "primary" => wgpu::Backends::DX12 | wgpu::Backends::VULKAN,
                    "metal" => wgpu::Backends::METAL,
                    "gl" => wgpu::Backends::GL,
                    other => panic!("unknown backends {other}"),
                }
            }
            "--step" => step = value(),
            "--power" => {
                power = match value().as_str() {
                    "high" => wgpu::PowerPreference::HighPerformance,
                    "low" => wgpu::PowerPreference::LowPower,
                    "none" => wgpu::PowerPreference::None,
                    other => panic!("unknown power preference {other}"),
                }
            }
            "--name" => name = Some(value()),
            "--fallback" => fallback = true,
            "--shader" => shader = Some(value()),
            "--help" | "-h" => {
                println!("see module docs");
                std::process::exit(0);
            }
            other => panic!("unknown argument {other}"),
        }
    }
    Args { backends, step, power, name, fallback, shader }
}

fn main() {
    START.get_or_init(Instant::now);
    println!(
        "[t=     0ms] probe pid={} backends={:?} WGPU_BACKEND={:?} WGPU_POWER_PREF={:?} WGPU_ADAPTER_NAME={:?}",
        std::process::id(),
        parse_args().backends,
        std::env::var("WGPU_BACKEND").ok(),
        std::env::var("WGPU_POWER_PREF").ok(),
        std::env::var("WGPU_ADAPTER_NAME").ok()
    );
    use std::io::Write;
    let _ = std::io::stdout().flush();
    start_heartbeat();
    let args = parse_args();
    let skip_enumerate = args.step == "instance";
    let stop_after_enumerate = args.step == "enumerate" || args.step == "instance";
    let stop_after_device = args.step == "device";
    let wants = |step: &str| args.step == "all" || args.step == step;

    stage(0, "creating instance");
    let instance = wgpu::Instance::new(wgpu::InstanceDescriptor {
        backends: args.backends,
        ..wgpu::InstanceDescriptor::new_without_display_handle()
    });
    stage(1, "instance created");

    let runtime = tokio::runtime::Builder::new_current_thread()
        .build()
        .expect("runtime");
    runtime.block_on(async move {
        let adapters = if !skip_enumerate {
            stage(2, "enumerate_adapters (may block)");
            let list = instance.enumerate_adapters(args.backends).await;
            stage(2, &format!("{} adapter(s)", list.len()));
            for (index, adapter) in list.iter().enumerate() {
                let info = adapter.get_info();
                let limits = adapter.limits();
                println!(
                    "            [{index}] name={:?} backend={:?} type={:?} driver={:?} driver_info={:?} vendor=0x{:04x} device=0x{:04x} max_texture_2d={} max_bind_groups={}",
                    info.name,
                    info.backend,
                    info.device_type,
                    info.driver,
                    info.driver_info,
                    info.vendor,
                    info.device,
                    limits.max_texture_dimension_2d,
                    limits.max_bind_groups,
                );
                use std::io::Write;
                let _ = std::io::stdout().flush();
            }
            list
        } else {
            Vec::new()
        };
        let _ = adapters;
        if stop_after_enumerate {
            stage(7, "stopping");
            return;
        }

        stage(3, &format!("request_adapter power={:?} fallback={}", args.power, args.fallback));
        let adapter = instance
            .request_adapter(&wgpu::RequestAdapterOptions {
                power_preference: args.power,
                force_fallback_adapter: args.fallback,
                compatible_surface: None,
                ..Default::default()
            })
            .await
            .expect("request_adapter failed");
        let info = adapter.get_info();
        stage(3, &format!("selected {:?} backend={:?} type={:?}", info.name, info.backend, info.device_type));

        stage(4, "request_device (may block)");
        let (device, queue) = adapter
            .request_device(&wgpu::DeviceDescriptor {
                label: Some("gpu_probe"),
                ..Default::default()
            })
            .await
            .expect("request_device failed");
        stage(4, "device created");

        device.on_uncaptured_error(Arc::new(|error| {
            println!("[gpu error] {error}");
        }));

        let scope = device.push_error_scope(wgpu::ErrorFilter::Validation);
        stage(5, "create_shader_module");
        let source = match &args.shader {
            Some(path) => std::fs::read_to_string(path).expect("read shader"),
            None => PROBE_WGSL.to_owned(),
        };
        let module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("probe"),
            source: wgpu::ShaderSource::Wgsl(source.into()),
        });
        stage(5, "shader module created (WGSL parsed by naga)");

        if stop_after_device {
            stage(7, "stopping");
            return;
        }

        stage(6, "create_render_pipeline (naga->HLSL->DXC/FXC, may block)");
        let layout = device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
            label: Some("probe"),
            bind_group_layouts: &[],
            ..Default::default()
        });
        let _pipeline = device.create_render_pipeline(&wgpu::RenderPipelineDescriptor {
            label: Some("probe"),
            layout: Some(&layout),
            vertex: wgpu::VertexState {
                module: &module,
                entry_point: Some("vs_main"),
                compilation_options: Default::default(),
                buffers: &[],
            },
            fragment: Some(wgpu::FragmentState {
                module: &module,
                entry_point: Some("fs_main"),
                compilation_options: Default::default(),
                targets: &[Some(wgpu::ColorTargetState {
                    format: wgpu::TextureFormat::Rgba8Unorm,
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
        stage(6, "render pipeline created");

        stage(7, "create_compute_pipeline (may block)");
        let compute = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("probe compute"),
            source: wgpu::ShaderSource::Wgsl(PROBE_COMPUTE_WGSL.into()),
        });
        let _compute_pipeline = device.create_compute_pipeline(&wgpu::ComputePipelineDescriptor {
            label: Some("probe"),
            layout: Some(&device.create_pipeline_layout(&wgpu::PipelineLayoutDescriptor {
                label: Some("probe"),
                bind_group_layouts: &[],
                ..Default::default()
            })),
            module: &compute,
            entry_point: Some("main"),
            compilation_options: Default::default(),
            cache: None,
        });
        stage(7, "compute pipeline created");

        if let Some(error) = scope.pop().await {
            println!("[validation error] {error}");
        }
        // Force one submission so the driver actually executes work.
        stage(8, "submit empty command buffer");
        let encoder = device.create_command_encoder(&wgpu::CommandEncoderDescriptor { label: None });
        queue.submit([encoder.finish()]);
        device.poll(wgpu::PollType::wait_indefinitely()).expect("poll");
        stage(8, "submission complete");
    });
    println!("[t={:>6}ms] probe complete", elapsed_ms());
}

const PROBE_WGSL: &str = r#"
@vertex
fn vs_main(@builtin(vertex_index) index: u32) -> @builtin(position) vec4<f32> {
    let x = f32(i32(index) - 1);
    let y = f32(i32(index & 1u) * 2 - 1);
    return vec4<f32>(x, y, 0.0, 1.0);
}
@fragment
fn fs_main() -> @location(0) vec4<f32> {
    return vec4<f32>(1.0, 0.0, 1.0, 1.0);
}
"#;

const PROBE_COMPUTE_WGSL: &str = r#"
@group(0) @binding(0) var<storage, read_write> data: array<u32>;
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3<u32>) {
    data[id.x] = data[id.x] + 1u;
}
"#;