//! Compare single-artboard Sketch controls with a specified native Sketch CLI.
use futureox_design_kernel::{
    Engine,
    export::{ExportBounds, RegionRequest},
    interop::import_sketch_report,
};
use image::RgbaImage;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{env, error::Error, fs, path::Path, process::Command};

type Result<T> = std::result::Result<T, Box<dyn Error>>;

fn sha256(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn compare(native: &RgbaImage, cpu: &RgbaImage) -> Result<serde_json::Value> {
    if native.dimensions() != cpu.dimensions() {
        return Err("native and kernel PNGs have different dimensions".into());
    }
    let count = u64::from(cpu.width()) * u64::from(cpu.height());
    let mut above = 0u64;
    let mut max = 0;
    let mut alpha_max = 0;
    let mut composite_above = [0u64; 2];
    let mut composite_max = [0; 2];
    for (a, b) in native.pixels().zip(cpu.pixels()) {
        let diff = std::array::from_fn::<_, 4, _>(|i| a[i].abs_diff(b[i]));
        let d = diff.into_iter().max().unwrap();
        max = max.max(d);
        alpha_max = alpha_max.max(diff[3]);
        above += u64::from(d > 16);
        for (index, background) in [0u32, 255].into_iter().enumerate() {
            let over = |pixel: &image::Rgba<u8>, channel: usize| {
                let alpha = u32::from(pixel[3]);
                (u32::from(pixel[channel]) * alpha + background * (255 - alpha) + 127) / 255
            };
            let d = (0..3)
                .map(|i| over(a, i).abs_diff(over(b, i)))
                .max()
                .unwrap();
            composite_max[index] = composite_max[index].max(d);
            composite_above[index] += u64::from(d > 16);
        }
    }
    Ok(json!({
        "size": [cpu.width(), cpu.height()], "pixels": count, "greaterThan16": above,
        "percentage": 100. * above as f64 / count as f64, "max": max, "maxAlpha": alpha_max,
        "greaterThan16OnBlackAndWhite": composite_above, "maxOnBlackAndWhite": composite_max
    }))
}

fn compare_file(tool: &Path, input: &Path, output: &Path) -> Result<()> {
    let input_bytes = fs::read(input)?;
    let report = import_sketch_report(&input_bytes)?;
    let doc = &report.document;
    let [page] = doc.pages.as_slice() else {
        return Err("expected one page".into());
    };
    let [id] = page.children.as_slice() else {
        return Err("expected one root artboard".into());
    };
    let board = &doc.nodes[id];
    let [a, b, c, d, x, y] = board.transform.0;
    if board.kind != "frame" || [a, b, c, d] != [1., 0., 0., 1.] {
        return Err("expected an axis-aligned root artboard".into());
    }
    fs::create_dir(output)?;
    let mut output_option = std::ffi::OsString::from("--output=");
    output_option.push(output);
    let native = Command::new(tool)
        .arg("export")
        .arg("artboards")
        .arg(input)
        .arg(output_option)
        .args([
            "--formats=png",
            "--scales=1,2",
            "--use-id-for-name=YES",
            "--serial=YES",
        ])
        .output()?;
    if !native.status.success() {
        return Err(format!(
            "Sketch export failed: {}",
            String::from_utf8_lossy(&native.stderr)
        )
        .into());
    }
    let pngs: Vec<_> = fs::read_dir(output)?
        .map(|e| e.map(|e| e.path()))
        .collect::<std::io::Result<_>>()?;
    if pngs.len() != 2
        || pngs
            .iter()
            .any(|p| p.extension().is_none_or(|ext| ext != "png"))
    {
        return Err("expected exactly the 1x and 2x native PNGs".into());
    }
    let mut engine = Engine::new();
    engine.load_document(&serde_json::to_string(doc)?)?;
    for scale in [1, 2] {
        let native = pngs
            .iter()
            .find(|p| {
                p.file_stem()
                    .is_some_and(|s| s.to_string_lossy().ends_with("@2x") == (scale == 2))
            })
            .ok_or("missing expected native export scale")?;
        let native_bytes = fs::read(native)?;
        let cpu_bytes = engine.render_region_png(&RegionRequest {
            page_id: page.id.clone(),
            bounds: ExportBounds {
                x,
                y,
                width: board.width,
                height: board.height,
            },
            scale: f64::from(scale),
            node_ids: None,
            raster_profile: None,
            color_output: None,
        })?;
        let native_image = image::load_from_memory(&native_bytes)?.to_rgba8();
        let cpu_image = image::load_from_memory(&cpu_bytes)?.to_rgba8();
        let metrics = compare(&native_image, &cpu_image)?;
        fs::write(output.join(format!("cpu-{scale}x.png")), &cpu_bytes)?;
        println!(
            "{}",
            json!({
                "input": input.file_name().map(|s| s.to_string_lossy()), "inputSha256": sha256(&input_bytes),
                "artboard": board.name, "scale": scale, "nativePngSha256": sha256(&native_bytes),
                "kernelPngSha256": sha256(&cpu_bytes), "metrics": metrics,
            })
        );
    }
    Ok(())
}

fn main() -> Result<()> {
    let args: Vec<_> = env::args_os().skip(1).collect();
    if args.len() < 3 {
        return Err(
            "usage: compare_sketch_native_png SKETCHTOOL NEW_OUTPUT_DIR FILE.sketch...".into(),
        );
    }
    let tool = Path::new(&args[0]).canonicalize()?;
    let version = Command::new(&tool).arg("--version").output()?;
    if !version.status.success() {
        return Err("unable to determine Sketch version".into());
    }
    eprintln!("{}", String::from_utf8_lossy(&version.stdout).trim());
    let output = Path::new(&args[1]);
    fs::create_dir(output)?;
    for (i, file) in args[2..].iter().enumerate() {
        compare_file(
            &tool,
            Path::new(file),
            &output.join(format!("case-{}", i + 1)),
        )?;
    }
    Ok(())
}
