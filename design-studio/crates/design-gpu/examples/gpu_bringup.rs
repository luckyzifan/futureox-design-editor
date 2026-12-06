//! Time the production `NativeGpu` bring-up with no client-supplied deadline.
//!
//! `design-render` bounds bring-up so a blocked driver cannot wedge startup;
//! this probe uses the same code path without the bound so the true cost of
//! each stage is visible. Set `FUTUREOX_GPU_TRACE=1` for per-stage lines.
//!
//! Usage:
//!   cargo run -p futureox-design-gpu --example gpu_bringup -- [dx12|vulkan|auto]
#![forbid(unsafe_code)]

use std::time::Instant;

#[tokio::main(flavor = "current_thread")]
async fn main() {
    let which = std::env::args().nth(1).unwrap_or_else(|| "auto".into());
    let backends = match which.as_str() {
        "dx12" => futureox_design_gpu::Backends::DX12,
        "vulkan" => futureox_design_gpu::Backends::VULKAN,
        "metal" => futureox_design_gpu::Backends::METAL,
        "auto" | "primary" => futureox_design_gpu::Backends::PRIMARY,
        other => {
            eprintln!("unknown backend {other}");
            std::process::exit(2);
        }
    };
    let started = Instant::now();
    match futureox_design_gpu::NativeGpu::new(backends).await {
        Ok(gpu) => {
            let description = gpu.description();
            println!(
                "bring-up ok in {}ms: name={:?} backend={} type={}",
                started.elapsed().as_millis(),
                description.name,
                description.backend,
                description.device_type
            );
        }
        Err(error) => {
            println!("bring-up failed in {}ms: {error}", started.elapsed().as_millis());
            std::process::exit(1);
        }
    }
}