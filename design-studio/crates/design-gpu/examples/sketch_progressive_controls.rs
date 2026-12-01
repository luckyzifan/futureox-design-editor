//! Compare the native CPU and Metal display paths on the #473 optical controls.
use std::{env, error::Error, fs, path::PathBuf};

use futureox_design_gpu::{Backends, NativeGpu};
use futureox_design_kernel::{Engine, RenderOptions, View, fidelity::RasterProfile, interop};

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<(), Box<dyn Error>> {
    let directory = env::args_os()
        .nth(1)
        .ok_or("expected a directory of single-artboard .sketch controls")?;
    let mut files: Vec<PathBuf> = fs::read_dir(directory)?
        .map(|item| item.map(|entry| entry.path()))
        .collect::<Result<_, _>>()?;
    files.retain(|path| path.extension().is_some_and(|ext| ext == "sketch"));
    files.sort();
    if files.is_empty() {
        return Err("no .sketch controls found".into());
    }
    let mut gpu = NativeGpu::new(Backends::METAL).await?;
    for file in files {
        let doc = interop::import_sketch_report(&fs::read(&file)?)?.document;
        let [page] = doc.pages.as_slice() else {
            return Err("expected one page".into());
        };
        let [id] = page.children.as_slice() else {
            return Err("expected one artboard".into());
        };
        let board = &doc.nodes[id];
        let [a, b, c, d, x, y] = board.transform.0;
        if board.kind != "frame" || [a, b, c, d] != [1., 0., 0., 1.] {
            return Err("expected an axis-aligned root artboard".into());
        }
        let mut engine = Engine::new();
        engine.load_document(&serde_json::to_string(&doc)?)?;
        for scale in [1u32, 2] {
            let density = f64::from(scale);
            let options = RenderOptions {
                page_id: page.id.clone(),
                width: (board.width * density).round() as u32,
                height: (board.height * density).round() as u32,
                view: View {
                    x: -x * density,
                    y: -y * density,
                    zoom: density,
                },
                transparent: true,
                grid: false,
                pixel_preview: None,
                animation: None,
                raster_profile: RasterProfile::Analytic,
                interactive_effects: false,
                checkerboard: false,
            };
            let scene = engine.compile_gpu(&options)?;
            let cpu = engine.render(&options)?;
            let device = gpu.render(&scene)?;
            if device.width != options.width
                || device.height != options.height
                || device.rgba.len() != cpu.len()
            {
                return Err("CPU and Metal framebuffer dimensions differ".into());
            }
            let mut different = 0;
            let mut maximum = 0;
            for (a, b) in cpu.chunks_exact(4).zip(device.rgba.chunks_exact(4)) {
                let delta = a.iter().zip(b).map(|(a, b)| a.abs_diff(*b)).max().unwrap();
                different += usize::from(delta > 0);
                maximum = maximum.max(delta);
            }
            println!(
                "{}",
                serde_json::json!({
                    "artboard":board.name, "scale":scale, "differentPixels":different,
                    "maxChannelDelta":maximum, "drawCalls":device.draw_calls,
                    "peakTextureBytes":device.peak_texture_bytes,
                })
            );
            if maximum > 1 {
                return Err(format!("{} {scale}x differs by {maximum} codes", board.name).into());
            }
        }
    }
    Ok(())
}
