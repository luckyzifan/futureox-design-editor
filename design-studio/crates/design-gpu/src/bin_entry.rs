//! Native renderer role shared by the executable entry points.

use base64::Engine as _;
#[path = "poll.rs"]
mod poll;
use crate::frame_shm::FrameShm;
use crate::serve_protocol::{
    self, ChunkedLoadAssembler, ChunkedLoadOutcome, Correlation, Protocol, Reply,
};
use crate::{Backends, NativeGpu, TileCache, TiledFrameHost, encode_png};
use futureox_design_kernel::tiled_renderer::RenderFeatureFlags;
use futureox_design_kernel::{
    Engine,
    blend::Pixel,
    color::{ColorOutput, ColorSpace, ToneMap},
};
use serde::Deserialize;
use serde_json::json;
use std::{path::PathBuf, time::Instant};

#[derive(Deserialize)]
struct Input {
    document: serde_json::Value,
    options: serde_json::Value,
}
struct Args {
    input: PathBuf,
    output: PathBuf,
    font: Option<PathBuf>,
    rgba: Option<PathBuf>,
    linear: Option<PathBuf>,
    color_output: Option<ColorOutput>,
    backend: String,
    compare: bool,
    repeat: usize,
    tile_cache: bool,
    image_mips: bool,
    /// CPU-tiled Sketch-parity path: the kernel tiled renderer rasterises
    /// tiles on worker threads (rasterize_concurrently) and the host
    /// assembles residency; repeated frames reuse tiles instead of paying
    /// the GPU rasteriser.
    cpu_tiled: bool,
    pan_step: Option<f64>,
    /// Interactive daemon mode (`--serve`, also implied by `--input -`): the
    /// Electron bridge sends JSON commands and receives framed replies.
    serve: bool,
    serve_protocol: Protocol,
    /// Opt-in FRS1 slot: the Electron host pre-creates this file and reads raw
    /// RGBA from offset 0 instead of stdout. Requires serve mode and the
    /// default FRB1 protocol.
    frame_shm: Option<PathBuf>,
}
fn args(mut args: impl Iterator<Item = String>) -> Result<Args, String> {
    let mut input: Option<PathBuf> = None;
    let mut output = None;
    let mut font = None;
    let mut rgba = None;
    let mut linear = None;
    let mut color_space = None;
    let mut tone_map = None;
    let mut backend = "auto".to_owned();
    let mut compare = false;
    let mut repeat = 1;
    let mut tile_cache = true;
    let mut image_mips = false;
    let mut cpu_tiled = false;
    let mut pan_step: Option<f64> = None;
    let mut serve = false;
    let mut serve_protocol = Protocol::Frb1;
    let mut frame_shm: Option<PathBuf> = None;
    while let Some(key) = args.next() {
        if key == "--help" || key == "-h" {
            println!(
                "design-render --input request.json --output result.png [--backend auto|metal|vulkan|dx12|cpu] [--font font.ttf] [--compare-cpu] [--rgba result.rgba] [--repeat 1..100] [--linear result.f32] [--color-output srgb|display-p3|rec2100-pq|rec2100-hlg] [--tone-map clip|reinhard|none] [--no-tile-cache] [--image-mips] [--cpu-tiled]\ndesign-render --serve [--serve-protocol json|frb1] [--backend auto|metal|vulkan|dx12|cpu] [--font font.ttf] [--cpu-tiled] [--frame-shm <path>]\nInput JSON: {{\"document\": <design document>, \"options\": <RenderOptions>}}. Native GPU supports analytic, figma, figmaSubpixel and figmaSoftware. GPU errors are reported; CPU is an explicit backend. Repeated renders reuse the dirty tile cache (byte-identical, falls back to full frames on rejection); --image-mips enables level-selected image sampling on both engines. --cpu-tiled routes frames through the kernel's Sketch-parity CPU tiled renderer (bucket-snapped zooms assemble tile residency byte-identically; other conditions fall back to full frames and are reported).\nServe mode reads JSON lines on stdin. Default frb1 requests require a stable session and increasing positive id, e.g. {{\"session\":\"demo\",\"id\":1,\"cmd\":\"load\",\"document\":\"<json>\"}}. Commands: load (document, optional base64 font), frame (options, optional damage and pan), stats, stop. Replies use FRB1 + little-endian u32 metadata length + u32 pixel length + UTF-8 JSON metadata + raw RGBA8 bytes. Control replies have no pixels. Use --serve-protocol json for legacy JSON lines and base64 frames. The default serve backend is the native GPU (Metal on macOS) with the kernel's four-bucket memory ledger installed into the device; --backend cpu forces the CPU tiled host for debugging."
            );
            println!(
                "--cpu-tiled selects CPU before device initialization and requires --backend auto or cpu."
            );
            println!(
                "--frame-shm <path> (opt-in, frb1 only) carries frame pixels through one host-preallocated 48 MiB file instead of stdout: the frame is written at offset 0 (visible through the OS file cache, no fsync), then stdout carries only FRS1 + metadata length + pixel length + metadata. Controls keep the FRB1 wire. The bridge is serial (one pending request), so a single slot suffices."
            );
            std::process::exit(0);
        }
        if key == "--compare-cpu" {
            compare = true;
            continue;
        }
        if key == "--no-tile-cache" {
            tile_cache = false;
            continue;
        }
        if key == "--image-mips" {
            image_mips = true;
            continue;
        }
        if key == "--cpu-tiled" {
            cpu_tiled = true;
            continue;
        }
        if key == "--serve" {
            serve = true;
            continue;
        }
        // Both spellings are accepted so the host can build one argument.
        if let Some(value) = key.strip_prefix("--frame-shm=") {
            if value.is_empty() {
                return Err("Missing value for --frame-shm".into());
            }
            frame_shm = Some(value.into());
            continue;
        }
        let value = args
            .next()
            .ok_or_else(|| format!("Missing value for {key}"))?;
        match key.as_str() {
            "--input" => input = Some(value.into()),
            "--output" => output = Some(value.into()),
            "--font" => font = Some(value.into()),
            "--rgba" => rgba = Some(value.into()),
            "--linear" => linear = Some(value.into()),
            "--frame-shm" => frame_shm = Some(value.into()),
            "--color-output" => {
                color_space = Some(
                    serde_json::from_value::<ColorSpace>(json!(value))
                        .map_err(|_| "Invalid output color space")?,
                )
            }
            "--tone-map" => {
                tone_map = Some(
                    serde_json::from_value::<ToneMap>(json!(value))
                        .map_err(|_| "Invalid tone mapper")?,
                )
            }
            "--serve-protocol" => serve_protocol = Protocol::parse(&value)?,
            "--backend" => backend = value,
            "--repeat" => repeat = value.parse().map_err(|_| "Invalid repeat count")?,
            "--pan-step" => pan_step = Some(value.parse().map_err(|_| "Invalid pan step")?),
            _ => return Err(format!("Unknown option {key}")),
        }
    }
    if !(1..=100).contains(&repeat) {
        return Err("Repeat must be 1..100".into());
    }
    if cpu_tiled {
        match backend.as_str() {
            "auto" => backend = "cpu".into(),
            "cpu" => {}
            "metal" | "vulkan" | "dx12" => {
                return Err("--cpu-tiled requires --backend auto or cpu".into());
            }
            _ => return Err("Unknown backend".into()),
        }
    }
    if compare && backend == "cpu" {
        return Err("--compare-cpu requires a GPU backend".into());
    }
    // `--input -` is the bridge's stdin marker; it implies serve mode.
    serve = serve || input.as_ref().is_some_and(|path| path.as_os_str() == "-");
    // The slot transport exists only for the correlated frb1 serve protocol;
    // any other combination fails here instead of degrading at frame time.
    if frame_shm.is_some() {
        if !serve {
            return Err("--frame-shm requires --serve".into());
        }
        if serve_protocol != Protocol::Frb1 {
            return Err("--frame-shm requires --serve-protocol frb1".into());
        }
    }
    if serve {
        if compare {
            return Err("--compare-cpu requires a batch render".into());
        }
        return Ok(Args {
            pan_step,
            input: PathBuf::new(),
            output: PathBuf::new(),
            font,
            rgba: None,
            linear: None,
            color_output: None,
            backend,
            compare: false,
            repeat: 1,
            tile_cache,
            image_mips,
            cpu_tiled,
            serve: true,
            serve_protocol,
            frame_shm,
        });
    }
    let color_output = if color_space.is_some() || tone_map.is_some() {
        let space = color_space.unwrap_or_default();
        Some(ColorOutput {
            space,
            tone_map: tone_map.unwrap_or(if matches!(space, ColorSpace::Pq | ColorSpace::Hlg) {
                ToneMap::None
            } else {
                ToneMap::Clip
            }),
        })
    } else {
        None
    };
    Ok(Args{pan_step,input:input.ok_or("Required: --input request.json --output result.png [--backend auto|metal|vulkan|dx12|cpu] [--font font.ttf] [--compare-cpu] [--rgba result.rgba] [--repeat 1..100]")?,output:output.ok_or("Missing --output")?,font,rgba,linear,color_output,backend,compare,repeat,tile_cache,image_mips,cpu_tiled,serve:false,serve_protocol,frame_shm:None})
}
fn read(path: &PathBuf, limit: u64) -> Result<Vec<u8>, String> {
    let meta = std::fs::metadata(path).map_err(|e| e.to_string())?;
    if meta.len() > limit {
        return Err(format!("Input exceeds {limit} byte budget"));
    }
    let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
    if bytes.len() as u64 > limit {
        return Err("Input grew beyond byte budget".into());
    }
    Ok(bytes)
}

#[cfg(test)]
mod cli_tests {
    use super::args;

    #[test]
    fn cpu_tiled_selects_cpu_in_batch_and_serve_modes() {
        let batch = args(
            [
                "--input",
                "fixture.json",
                "--output",
                "frame.png",
                "--cpu-tiled",
            ]
            .into_iter()
            .map(str::to_owned),
        )
        .unwrap();
        assert!(!batch.serve);
        assert!(batch.cpu_tiled);
        assert_eq!(batch.backend, "cpu");

        let serve = args(
            ["--serve", "--cpu-tiled", "--backend", "auto"]
                .into_iter()
                .map(str::to_owned),
        )
        .unwrap();
        assert!(serve.serve);
        assert!(serve.cpu_tiled);
        assert_eq!(serve.backend, "cpu");
    }

    #[test]
    fn cpu_tiled_rejects_an_explicit_gpu_or_a_gpu_comparison() {
        let backend = args(
            ["--serve", "--cpu-tiled", "--backend", "dx12"]
                .into_iter()
                .map(str::to_owned),
        );
        assert_eq!(
            backend.err().as_deref(),
            Some("--cpu-tiled requires --backend auto or cpu")
        );

        let compare = args(
            [
                "--input",
                "fixture.json",
                "--output",
                "frame.png",
                "--cpu-tiled",
                "--compare-cpu",
            ]
            .into_iter()
            .map(str::to_owned),
        );
        assert_eq!(
            compare.err().as_deref(),
            Some("--compare-cpu requires a GPU backend")
        );
    }

    #[test]
    fn gpu_comparison_is_batch_only() {
        let result = args(
            ["--input", "-", "--compare-cpu"]
                .into_iter()
                .map(str::to_owned),
        );
        assert_eq!(
            result.err().as_deref(),
            Some("--compare-cpu requires a batch render")
        );
    }

    #[test]
    fn serve_defaults_to_framed_replies_and_accepts_explicit_json() {
        use super::Protocol;
        for flags in [vec!["--serve"], vec!["--input", "-"]] {
            let serve = args(flags.into_iter().map(str::to_owned)).unwrap();
            assert!(serve.serve);
            assert_eq!(serve.serve_protocol, Protocol::Frb1);
            assert!(serve.frame_shm.is_none());
        }
        let legacy = args(
            ["--serve", "--serve-protocol", "json"]
                .into_iter()
                .map(str::to_owned),
        )
        .unwrap();
        assert_eq!(legacy.serve_protocol, Protocol::Json);
    }

    #[test]
    fn frame_shm_requires_serve_and_the_frb1_protocol() {
        let serve = args(
            ["--serve", "--frame-shm", "C:/slot.rgba"]
                .into_iter()
                .map(str::to_owned),
        )
        .unwrap();
        assert_eq!(
            serve.frame_shm.as_deref(),
            Some(std::path::Path::new("C:/slot.rgba"))
        );
        let joined = args(
            [
                "--serve",
                "--serve-protocol",
                "frb1",
                "--frame-shm=C:/slot.rgba",
            ]
            .into_iter()
            .map(str::to_owned),
        )
        .unwrap();
        assert_eq!(
            joined.frame_shm.as_deref(),
            Some(std::path::Path::new("C:/slot.rgba"))
        );
        // Combined with the json protocol the transport fails closed at startup.
        assert_eq!(
            args(
                [
                    "--serve",
                    "--serve-protocol",
                    "json",
                    "--frame-shm",
                    "C:/slot.rgba"
                ]
                .into_iter()
                .map(str::to_owned)
            )
            .err()
            .as_deref(),
            Some("--frame-shm requires --serve-protocol frb1")
        );
        // A batch render never opens the slot.
        assert_eq!(
            args(
                [
                    "--input",
                    "i.json",
                    "--output",
                    "o.png",
                    "--serve-protocol",
                    "frb1",
                    "--frame-shm",
                    "C:/slot.rgba"
                ]
                .into_iter()
                .map(str::to_owned)
            )
            .err()
            .as_deref(),
            Some("--frame-shm requires --serve")
        );
        assert!(
            args(
                ["--serve", "--serve-protocol", "frb1", "--frame-shm="]
                    .into_iter()
                    .map(str::to_owned)
            )
            .is_err()
        );
        // The default serve path carries no slot.
        assert!(
            args(
                ["--serve", "--serve-protocol", "frb1"]
                    .into_iter()
                    .map(str::to_owned)
            )
            .unwrap()
            .frame_shm
            .is_none()
        );
    }
}

/// The bundled executable only displays static usage errors. Keep runtime
/// errors (including driver and document details) out of that channel.
#[derive(Debug)]
pub enum LaunchError {
    Usage(&'static str),
    Failed(String),
}

pub fn main_with_args(argv: impl Iterator<Item = String>) -> Result<(), String> {
    launch(argv).map_err(|error| match error {
        LaunchError::Usage(message) => message.to_owned(),
        LaunchError::Failed(error) => error,
    })
}

pub fn launch(argv: impl Iterator<Item = String>) -> Result<(), LaunchError> {
    let a = args(argv).map_err(LaunchError::Failed)?;
    // Reject invalid settings before opening frame slots or starting the
    // device thread. Automatic CPU recovery is for hardware failures only.
    #[cfg(windows)]
    if a.backend != "cpu" {
        let raw = std::env::var_os("CORE_GPU_WORKING_BUDGET_MIB");
        crate::device::native_surface_budget_bytes(raw.as_ref().map(|v| v.to_str().unwrap_or("")))
            .map_err(LaunchError::Usage)?;
    }
    let result = run(a);
    #[cfg(windows)]
    if let Err(error) = &result
        && std::env::var("FUTUREOX_WINDOWS_TEST_FAILURE_STAGE").as_deref() == Ok("1")
    {
        eprintln!("FUTUREOX_GPU_FAILURE {}", failure_stage(error));
    }
    result.map_err(LaunchError::Failed)
}

#[cfg(any(windows, test))]
fn failure_stage(error: &str) -> &'static str {
    for (prefix, stage) in [
        ("GPU_DEVICE_LOST:", "device"),
        ("Native GPU initialization", "startup"),
        ("Native GPU device:", "startup"),
        ("GPU shader compile budget", "compile"),
        ("GPU completion:", "completion"),
        ("GPU mapping callback:", "callback"),
        ("GPU mapped range:", "mapping"),
        ("GPU readback:", "mapping"),
        ("GPU surface budget", "budget"),
    ] {
        if error.starts_with(prefix) {
            return stage;
        }
    }
    "other"
}

#[test]
fn windows_failure_tags_never_copy_error_details() {
    assert_eq!(failure_stage("GPU mapping callback: private"), "callback");
    assert_eq!(failure_stage("GPU_DEVICE_LOST: private"), "device");
    assert_eq!(failure_stage("unrecognized\nGPU completion: detail"), "other");
}

fn run(a: Args) -> Result<(), String> {
    if a.serve {
        return serve(a);
    }
    let input = read(&a.input, 32 * 1024 * 1024)?;
    let font = if let Some(path) = &a.font {
        Some(read(path, 32 * 1024 * 1024)?)
    } else {
        None
    };
    let backends = match a.backend.as_str() {
        "auto" => Backends::PRIMARY,
        "metal" => Backends::METAL,
        "vulkan" => Backends::VULKAN,
        "dx12" => Backends::DX12,
        "cpu" => Backends::empty(),
        _ => return Err("Unknown backend".into()),
    };
    #[cfg(windows)]
    let (ready, pending) = if overlap_scene_load(
        backends,
        std::env::var("CORE_GPU_PREFERENCE").ok().as_deref(),
        std::env::var("FUTUREOX_VULKAN_SCENE_OVERLAP").ok().as_deref(),
    ) {
        (None, start_gpu(backends)?)
    } else {
        (acquire_gpu(backends, a.backend == "auto" && !a.compare)?, None)
    };
    #[cfg(not(windows))]
    let mut gpu = if backends.is_empty() {
        None
    } else {
        Some(poll::block_on(NativeGpu::new(backends))?)
    };
    let compare = a.compare;
    let repeat = a.repeat;
    let output_color = a.color_output;
    let tile_cache = a.tile_cache;
    let image_mips = a.image_mips;
    let cpu_tiled = a.cpu_tiled;
    let pan_step = a.pan_step;
    let (png, rgba, linear, report, passed) = (move || -> Result<_, String> {
        let input: Input = futureox_design_kernel::scene_store::parse_json_slice(&input)
            .map_err(|e| e.to_string())?;
        let mut engine = Engine::new();
        engine.fonts.enable_local_sketch_ui();
        engine.fonts.enable_local_source_fonts();
        if let Ok(spec) = std::env::var("FUTUREOX_FONT_FALLBACKS") {
            engine.fonts.install_platform_fallbacks_json(&spec);
        }
        if let Some(font) = font {
            engine.load_font(&font)?;
        }
        engine.load_document(&input.document.to_string())?;
        let output_color = output_color.or(input
            .options
            .get("colorOutput")
            .cloned()
            .map(serde_json::from_value::<ColorOutput>)
            .transpose()
            .map_err(|e| e.to_string())?);
        let mut options = engine.parse_options(input.options)?;
        let settings = engine.color_settings();
        if output_color.is_some() && settings.is_none() {
            return Err("Color output requires a schema 3 managed document".into());
        }
        let mut timings = Vec::new();
        let mut frame_report = serde_json::Value::Null;
        let mut rgba = Vec::new();
        let mut linear: Option<Vec<f32>> = None;
        // Only the explicitly discrete path can still be initializing.
        #[cfg(windows)]
        let mut gpu = ready.or(finish_gpu(pending, a.backend == "auto" && !compare)?);
        if image_mips {
            engine.set_image_mips(true);
            if let Some(gpu) = &mut gpu {
                gpu.set_image_mips(true);
            }
        }
        let cpu_tiled_used = cpu_tiled;
        let mut host = if cpu_tiled_used {
            engine.tiled_renderer_mut().set_flags(RenderFeatureFlags {
                rasterize_concurrently: true,
                ..RenderFeatureFlags::default()
            });
            Some(TiledFrameHost::new())
        } else {
            None
        };
        let tile_cache_used = tile_cache && gpu.is_some() && !cpu_tiled_used;
        let mut tile_cache = if tile_cache_used {
            Some(TileCache::new())
        } else {
            None
        };
        let mut cached_tiles = 0_usize;
        let mut rendered_tiles = 0_usize;
        let mut tile_cache_bytes = 0_usize;
        let mut tile_fallbacks = 0_usize;
        let mut tile_fallback_reason = String::new();
        let output_transform = settings.map(|s| s.prepare_output(Default::default()));
        let start = Instant::now();
        let scene = if gpu.is_some() {
            Some(engine.compile_gpu(&options)?)
        } else {
            None
        };
        let compile_ms = start.elapsed().as_secs_f64() * 1000.;
        for frame_index in 0..repeat {
            // An optional camera pan between repeats turns the loop into the
            // interactive benchmark: tiled hosts rasterise only the newly
            // exposed tile columns, plain paths re-render the full frame.
            if frame_index > 0 {
                if let Some(step) = pan_step {
                    options.view.x += step;
                }
            }
            let start = Instant::now();
            if let Some(host) = &mut host {
                let result = host.render(&mut engine, &options, None)?;
                frame_report = serde_json::to_value(&result).map_err(|e| e.to_string())?;
                rgba = result.rgba;
                linear = result.linear;
            } else if let Some(gpu) = &mut gpu {
                let scene = scene.as_ref().ok_or("Missing GPU scene")?;
                // The dirty tile cache composes only changed tiles and is
                // byte-identical to a full frame; any rejection (budget,
                // unsupported feature) permanently falls back this run.
                let result = if let Some(cache) = &mut tile_cache {
                    match cache.render(gpu, &mut engine, &options) {
                        Ok(result) => {
                            let stats = &cache.stats;
                            cached_tiles += stats.tiles_cached;
                            rendered_tiles += stats.tiles_rendered;
                            tile_cache_bytes = tile_cache_bytes.max(stats.cache_bytes);
                            result
                        }
                        Err(reason) => {
                            tile_fallbacks += 1;
                            tile_fallback_reason = reason;
                            tile_cache = None;
                            gpu.render(scene)?
                        }
                    }
                } else {
                    gpu.render(scene)?
                };
                frame_report = serde_json::to_value(&result).map_err(|e| e.to_string())?;
                rgba = result.rgba;
                linear = result.linear;
            } else if let Some(transform) = output_transform.as_ref() {
                let pixels = engine.render_linear(&options)?;
                if settings.is_some_and(|value| !value.uses_encoded_p3()) {
                    let mut bytes = vec![0_u8; pixels.len() * 4];
                    futureox_design_kernel::encode_srgb_rgba8_pixels(&pixels, &mut bytes);
                    rgba = bytes;
                } else {
                    rgba = pixels
                        .iter()
                        .flat_map(|p| {
                            transform
                                .apply(*p)
                                .map(|v| (v.clamp(0., 1.) * 255.).round_ties_even() as u8)
                        })
                        .collect();
                }
                linear = Some(futureox_design_kernel::native_accel::pixels_into_f32_vec(pixels));
            } else {
                rgba = engine.render(&options)?;
            }
            timings.push(start.elapsed().as_secs_f64() * 1000.);
        }
        let parity = if compare && gpu.is_some() {
            if let Some(linear) = &linear {
                let cpu = futureox_design_kernel::native_accel::pixels_into_f32_vec(
                    engine.render_linear(&options)?,
                );
                if cpu.len() != linear.len() {
                    return Err("CPU/GPU dimensions differ".into());
                }
                let mut max = 0_f32;
                let mut violations = 0;
                for (a, b) in cpu.iter().zip(linear) {
                    let error = (a - b).abs();
                    max = max.max(error);
                    if error > 0.002 + 0.003 * a.abs() {
                        violations += 1;
                    }
                }
                Some(
                    json!({"kind":"fp16-numerical","maxAbsoluteError":max,"absoluteTolerance":0.002,"relativeTolerance":0.003,"violations":violations,"passed":violations==0}),
                )
            } else {
                let cpu = engine.render(&options)?;
                if cpu.len() != rgba.len() {
                    return Err("CPU/GPU dimensions differ".into());
                }
                let max = cpu
                    .iter()
                    .zip(&rgba)
                    .map(|(a, b)| a.abs_diff(*b))
                    .max()
                    .unwrap_or(0);
                let different = cpu
                    .chunks_exact(4)
                    .zip(rgba.chunks_exact(4))
                    .filter(|(a, b)| a != b)
                    .count();
                Some(
                    json!({"kind":"rgba8-byte","maxChannelError":max,"differentPixels":different,"passed":max==0}),
                )
            }
        } else {
            None
        };
        let passed = parity.as_ref().is_none_or(|p| p["passed"] == true);
        let png = if let (Some(settings), Some(linear)) = (settings, &linear) {
            let pixels: Vec<_> = linear
                .chunks_exact(4)
                .map(|p| Pixel([p[0], p[1], p[2], p[3]]))
                .collect();
            futureox_design_kernel::export::encode_color_png(
                options.width,
                options.height,
                &pixels,
                settings,
                output_color.unwrap_or_default(),
            )?
        } else {
            encode_png(options.width, options.height, &rgba)?
        };
        let report = json!({"backend":gpu.as_ref().map(|g|g.description()),"cpu":gpu.is_none(),"colorManagement":settings,"colorOutput":settings.map(|_|output_color.unwrap_or_default()),"compileMs":compile_ms,"frame":frame_report,"timingsMs":timings,"parity":parity,
            "imageMips":image_mips,
            "cpuTiled":{"enabled":cpu_tiled_used,"stats":host.as_ref().map(|h|serde_json::to_value(h.stats()).map_err(|e|e.to_string())).transpose()?},
            "tileCache":{"enabled":tile_cache_used,"cachedTiles":cached_tiles,"renderedTiles":rendered_tiles,"cacheBytes":tile_cache_bytes,"fallbacks":tile_fallbacks,"fallbackReason":if tile_fallbacks>0{json!(tile_fallback_reason)}else{serde_json::Value::Null}}});
        Ok((png, rgba, linear, report, passed))
    })()?;
    std::fs::write(a.output, png).map_err(|e| e.to_string())?;
    if let Some(path) = a.rgba {
        std::fs::write(path, rgba).map_err(|e| e.to_string())?;
    }
    if let Some(path) = a.linear {
        let values = linear.ok_or("Float output requires a managed document")?;
        let fallback;
        let bytes = match futureox_design_kernel::native_accel::f32_le_bytes(&values) {
            Some(bytes) => bytes,
            None => {
                fallback = values.iter().flat_map(|v| v.to_le_bytes()).collect::<Vec<_>>();
                &fallback
            }
        };
        std::fs::write(path, bytes).map_err(|e| e.to_string())?;
    }
    println!(
        "{}",
        serde_json::to_string_pretty(&report).map_err(|e| e.to_string())?
    );
    if !passed {
        return Err("Native GPU/CPU parity failed; diagnostic output was saved".into());
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Serve mode for frontend/design-desktop/src/native-render.mjs.
// ---------------------------------------------------------------------------

// Driver stacks on hybrid GPUs, remote displays, or degraded environments can
// block adapter/device creation indefinitely. `auto` falls back to the exact
// CPU tiled renderer instead of stalling the first frame; an explicitly named
// backend keeps reporting the failure.
const GPU_INIT_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(20);

// A hybrid Intel run faulted during concurrent startup. On discrete
// Vulkan a large readback improved, but glass launch tails did not.
// Keep the established serialized order unless the host requests a trial.
#[cfg(any(windows, test))]
fn overlap_scene_load(backends: Backends, preference: Option<&str>, opt_in: Option<&str>) -> bool {
    opt_in == Some("1") && preference == Some("discrete") && backends.contains(Backends::VULKAN)
}

#[cfg(test)]
#[test]
fn only_explicit_discrete_vulkan_candidates_overlap_scene_load() {
    for api in [Backends::PRIMARY, Backends::VULKAN] {
        assert!(overlap_scene_load(api, Some("discrete"), Some("1")));
        for value in [None, Some("0"), Some("true"), Some("1 ")] {
            assert!(!overlap_scene_load(api, Some("discrete"), value));
        }
        for value in [None, Some("auto"), Some("integrated"), Some("invalid")] {
            assert!(!overlap_scene_load(api, value, Some("1")));
        }
    }
    assert!(!overlap_scene_load(Backends::DX12, Some("discrete"), Some("1")));
    assert!(!overlap_scene_load(Backends::empty(), Some("discrete"), Some("1")));
}

fn acquire_gpu(backends: Backends, fallback: bool) -> Result<Option<NativeGpu>, String> {
    finish_gpu(start_gpu(backends)?, fallback)
}

struct PendingGpu {
    result: std::sync::mpsc::Receiver<(std::time::Instant, Result<NativeGpu, String>)>,
    deadline: std::time::Instant,
}

// The integrated DX12 device can also fail to open during concurrent
// Vulkan discovery. Share the existing session lock and absolute deadline.
// This covers initialization only, never scene compilation or frame work.
#[cfg(any(windows, test))]
fn serialize_driver_open(backends: Backends, preference: Option<&str>) -> bool {
    backends.contains(Backends::VULKAN)
        || (backends == Backends::DX12 && preference == Some("integrated"))
}

#[test]
fn only_integrated_dx12_joins_vulkan_startup() {
    assert!(serialize_driver_open(Backends::DX12, Some("integrated")));
    for preference in [None, Some("auto"), Some("discrete"), Some("invalid")] {
        assert!(!serialize_driver_open(Backends::DX12, preference));
        assert!(serialize_driver_open(Backends::VULKAN, preference));
        assert!(serialize_driver_open(Backends::PRIMARY, preference));
    }
    assert!(!serialize_driver_open(Backends::empty(), Some("integrated")));
}

fn start_gpu(backends: Backends) -> Result<Option<PendingGpu>, String> {
    if backends.is_empty() {
        return Ok(None);
    }
    let (tx, rx) = std::sync::mpsc::channel();
    let deadline = std::time::Instant::now() + GPU_INIT_TIMEOUT;
    // A blocked driver call cannot be cancelled; the thread is left to the
    // process exit rather than wedging startup.
    std::thread::Builder::new()
        .name("futureox-gpu-init".into())
        .spawn(move || {
            let open = || poll::block_on(NativeGpu::new_for_render_process(backends));
            #[cfg(windows)]
            let result = if serialize_driver_open(
                backends,
                std::env::var("CORE_GPU_PREFERENCE").ok().as_deref(),
            ) {
                futureox_design_native_accel::windows_adapter::with_vulkan_startup(deadline, open)
            } else {
                open()
            };
            #[cfg(not(windows))]
            let result = open();
            let _ = tx.send((std::time::Instant::now(), result));
        })
        .map_err(|error| format!("Could not start GPU initialization: {error}"))?;
    Ok(Some(PendingGpu { result: rx, deadline }))
}

fn finish_gpu(pending: Option<PendingGpu>, fallback: bool) -> Result<Option<NativeGpu>, String> {
    let Some(PendingGpu { result, deadline }) = pending else { return Ok(None); };
    // CPU loading must neither restart nor extend the driver's timeout.
    // A device completed in time is still accepted after a long CPU load.
    match result.recv_timeout(deadline.saturating_duration_since(std::time::Instant::now()))
        .and_then(|(finished, gpu)| if finished <= deadline { Ok(gpu) } else { Err(std::sync::mpsc::RecvTimeoutError::Timeout) }) {
        Ok(Ok(gpu)) => Ok(Some(gpu)),
        Ok(Err(error)) if fallback => {
            eprintln!("Native GPU unavailable ({error}); using CPU tiled renderer");
            Ok(None)
        }
        Ok(Err(error)) => Err(error),
        Err(_) if fallback => {
            eprintln!(
                "Native GPU initialization timed out after {}s; using CPU tiled renderer",
                GPU_INIT_TIMEOUT.as_secs()
            );
            Ok(None)
        }
        Err(_) => Err(format!(
            "Native GPU initialization timed out after {}s",
            GPU_INIT_TIMEOUT.as_secs()
        )),
    }
}

struct ServeGpuPolicy {
    backends: Backends,
    allow_gpu_recreate: bool,
    auto_cpu_fallback: bool,
}

fn serve(a: Args) -> Result<(), String> {
    let font = if let Some(path) = &a.font {
        Some(read(path, 32 * 1024 * 1024)?)
    } else {
        None
    };
    // Open the host's slot before device creation so a misconfigured path is a
    // structured startup error rather than a silently slower first frame.
    let frame_shm = match a.frame_shm.as_deref() {
        Some(path) => Some(FrameShm::open(path)?),
        None => None,
    };
    let backends = match a.backend.as_str() {
        "auto" => Backends::PRIMARY,
        "metal" => Backends::METAL,
        "vulkan" => Backends::VULKAN,
        "dx12" => Backends::DX12,
        "cpu" => Backends::empty(),
        _ => return Err("Unknown backend".into()),
    };
    let auto_cpu_fallback = a.backend == "auto";
    let gpu = acquire_gpu(backends, auto_cpu_fallback)?;
    // A CPU backend renders through the Sketch-parity tiled host, keeping the
    // debugging counters the bridge protocol was shaped around.
    let cpu_tiled = a.cpu_tiled || gpu.is_none();
    let policy = ServeGpuPolicy {
        backends,
        allow_gpu_recreate: !backends.is_empty() && !cpu_tiled,
        auto_cpu_fallback,
    };
    serve_loop(gpu, font, cpu_tiled, a.serve_protocol, frame_shm, policy)
}

#[derive(Default)]
struct NativeServeTiles {
    pan_reuse: bool,
    cache: TileCache,
    tiles_rasterised: usize,
    tiles_cached: usize,
    unchanged_frames: usize,
    full_frames: usize,
}

fn activate_cpu_tiled_fallback(
    cpu_tiled: &mut bool,
    host: &mut Option<TiledFrameHost>,
    engine: Option<&mut Engine>,
) {
    *cpu_tiled = true;
    if let Some(engine) = engine {
        engine.tiled_renderer_mut().set_flags(RenderFeatureFlags {
            rasterize_concurrently: true,
            ..RenderFeatureFlags::default()
        });
    }
    if host.is_none() {
        *host = Some(TiledFrameHost::new());
    }
}

fn recover_lost_gpu(
    gpu: &mut Option<NativeGpu>,
    backend: &mut Option<String>,
    native_tiles: &mut NativeServeTiles,
    engine: Option<&mut Engine>,
    host: &mut Option<TiledFrameHost>,
    cpu_tiled: &mut bool,
    policy: &ServeGpuPolicy,
) -> Result<bool, String> {
    if !gpu.as_ref().is_some_and(NativeGpu::is_device_lost) {
        if gpu.is_none() && host.is_none() && !*cpu_tiled && !policy.backends.is_empty() {
            return Err("GPU_DEVICE_LOST: native GPU device is unavailable".into());
        }
        return Ok(false);
    }
    // Clear every cached tile surface and drop the lost device before creating
    // a replacement so stale handles never leak across TDR recovery.
    native_tiles.cache.clear();
    *gpu = None;
    *backend = None;
    if !policy.allow_gpu_recreate {
        return Err("GPU_DEVICE_LOST: native GPU device was lost".into());
    }
    eprintln!("Native GPU device lost; clearing tile cache and recreating device");
    match acquire_gpu(policy.backends, false) {
        Ok(Some(mut replacement)) => {
            if let Some(engine) = engine {
                replacement.set_memory_ledger(engine.gpu_memory_ledger());
            }
            *backend = Some(replacement.description().backend.clone());
            *gpu = Some(replacement);
            Ok(true)
        }
        Ok(None) if policy.auto_cpu_fallback => {
            eprintln!("Native GPU unavailable after loss; falling back to CPU tiled renderer");
            activate_cpu_tiled_fallback(cpu_tiled, host, engine);
            Ok(true)
        }
        Err(error) if policy.auto_cpu_fallback => {
            eprintln!("Native GPU recovery failed ({error}); falling back to CPU tiled renderer");
            activate_cpu_tiled_fallback(cpu_tiled, host, engine);
            Ok(true)
        }
        Ok(None) => Err("GPU_DEVICE_LOST: device recovery returned no GPU adapter".into()),
        Err(error) => Err(format!("GPU_DEVICE_LOST: device recovery failed ({error})")),
    }
}

fn serve_pan_reuse_enabled(value: Option<&str>) -> bool {
    !value.is_some_and(|value| {
        matches!(
            value.trim().to_ascii_lowercase().as_str(),
            "0" | "false" | "off" | "no"
        )
    })
}

#[cfg(test)]
#[test]
fn serve_pan_reuse_defaults_on_with_negative_control() {
    assert!(serve_pan_reuse_enabled(None));
    for value in ["0", "false", "Off", " NO "] {
        assert!(!serve_pan_reuse_enabled(Some(value)), "{value}");
    }
    for value in ["", "1", "true", "On", " YES "] {
        assert!(serve_pan_reuse_enabled(Some(value)), "{value}");
    }
}

fn serve_loop(
    mut gpu: Option<NativeGpu>,
    font: Option<Vec<u8>>,
    mut cpu_tiled: bool,
    protocol: Protocol,
    mut frame_shm: Option<FrameShm>,
    policy: ServeGpuPolicy,
) -> Result<(), String> {
    use std::io::{BufRead, Read, Write};
    let mut backend = gpu.as_ref().map(|g| g.description().backend.clone());
    let stdin = std::io::stdin();
    let stdout = std::io::stdout();
    let mut out = stdout.lock();
    let mut engine: Option<Engine> = None;
    let mut host: Option<TiledFrameHost> = None;
    // The host opts in once at launch. Documents and frame requests cannot enable reuse.
    let mut native_tiles = NativeServeTiles {
        pan_reuse: serve_pan_reuse_enabled(
            std::env::var("FUTUREOX_SERVE_PAN_REUSE").ok().as_deref(),
        ),
        ..NativeServeTiles::default()
    };
    let mut frames = 0_usize;
    let mut total_render_ms = 0_f64;
    let mut input = stdin.lock();
    let mut correlation: Option<Correlation> = None;
    let mut upload =
        ChunkedLoadAssembler::new(futureox_design_kernel::capacity::document_byte_limit());
    loop {
        let mut line = String::new();
        let read = input
            .by_ref()
            .take((serve_protocol::MAX_REQUEST_BYTES + 2) as u64)
            .read_line(&mut line);
        if matches!(read, Ok(0)) {
            break;
        }
        let line = match read.map(|_| line) {
            Ok(line) => line,
            Err(e) => {
                upload.clear();
                if protocol == Protocol::Frb1 {
                    return Err(format!("Stdin read failed: {e}"));
                }
                if serve_protocol::emit(
                    &mut out,
                    protocol,
                    Reply::error(format!("Stdin read failed: {e}")),
                    None,
                )
                .is_err()
                {
                    break;
                }
                continue;
            }
        };
        if line.len() > serve_protocol::MAX_REQUEST_BYTES + 1 || !line.ends_with('\n') {
            return Err("Native render command exceeds limit or is truncated".into());
        }
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let message: serde_json::Value =
            match futureox_design_kernel::scene_store::parse_json_str(line) {
                Ok(message) => message,
                Err(e) => {
                    upload.clear();
                    if protocol == Protocol::Frb1 {
                        return Err(format!("Invalid command line: {e}"));
                    }
                    if serve_protocol::emit(
                        &mut out,
                        protocol,
                        Reply::error(format!("Invalid command line: {e}")),
                        None,
                    )
                    .is_err()
                    {
                        break;
                    }
                    continue;
                }
            };
        if protocol == Protocol::Frb1 {
            correlation = Some(Correlation::read(&message, correlation.as_ref())?);
        }
        let command = message.get("cmd").and_then(serde_json::Value::as_str);
        let result = if upload.is_active() && !matches!(command, Some("loadChunk") | Some("stop")) {
            upload.clear();
            Err("Interrupted chunked load transfer".into())
        } else {
            match command {
                Some("load") => serve_load(
                    &message,
                    &font,
                    gpu.as_mut(),
                    cpu_tiled,
                    &mut engine,
                    &mut host,
                )
                .map(|()| {
                    // A replacement engine starts content revision again.
                    // Retained desktop pixels belong to the engine that presented them.
                    native_tiles.cache.clear();
                    Reply::control(json!({"type":"loaded"}))
                }),
                Some("loadChunk") => match upload.accept(&message) {
                    Ok(ChunkedLoadOutcome::Accepted {
                        upload_id,
                        index,
                        received_bytes,
                    }) => Ok(Reply::control(json!({
                        "type":"loadChunkAck","uploadId":upload_id,
                        "index":index,"receivedBytes":received_bytes
                    }))),
                    Ok(ChunkedLoadOutcome::Completed {
                        document,
                        extra_font,
                    }) => serve_load_document(
                        &document,
                        font.as_deref(),
                        extra_font.as_deref(),
                        gpu.as_mut(),
                        cpu_tiled,
                        &mut engine,
                        &mut host,
                    )
                    .map(|()| {
                        native_tiles.cache.clear();
                        Reply::control(json!({"type":"loaded"}))
                    }),
                    Err(error) => Err(error),
                },
                Some("frame") => {
                    if let Err(err) = recover_lost_gpu(
                        &mut gpu,
                        &mut backend,
                        &mut native_tiles,
                        engine.as_mut(),
                        &mut host,
                        &mut cpu_tiled,
                        &policy,
                    ) {
                        Err(err)
                    } else {
                        let first = serve_frame(
                            protocol,
                            &message,
                            engine.as_mut(),
                            host.as_mut(),
                            gpu.as_mut(),
                            backend.as_deref(),
                            &mut native_tiles,
                            &mut frames,
                            &mut total_render_ms,
                        );
                        match first {
                            Ok(reply) => Ok(reply),
                            Err(err) if gpu.as_ref().is_some_and(NativeGpu::is_device_lost) => {
                                match recover_lost_gpu(
                                    &mut gpu,
                                    &mut backend,
                                    &mut native_tiles,
                                    engine.as_mut(),
                                    &mut host,
                                    &mut cpu_tiled,
                                    &policy,
                                ) {
                                    Ok(true) => serve_frame(
                                        protocol,
                                        &message,
                                        engine.as_mut(),
                                        host.as_mut(),
                                        gpu.as_mut(),
                                        backend.as_deref(),
                                        &mut native_tiles,
                                        &mut frames,
                                        &mut total_render_ms,
                                    ),
                                    Ok(false) => Err(err),
                                    Err(recovery_err) => Err(recovery_err),
                                }
                            }
                            Err(err) => Err(err),
                        }
                    }
                }
                Some("patch") => serve_patch(&message, engine.as_mut(), &mut host, &mut native_tiles),
                Some("interactionTransforms") => {
                    serve_interaction_transforms(&message, engine.as_mut(), &mut host, &mut native_tiles)
                }
                Some("stats") => match &engine {
                    Some(engine) => serde_json::to_value(engine.gpu_memory_breakdown())
                        .map(|gpu_memory| {
                            Reply::control(
                                json!({"type":"stats","stats":{"gpu_memory":gpu_memory}}),
                            )
                        })
                        .map_err(|e| e.to_string()),
                    None => Err("Stats requested before a document was loaded".into()),
                },
                Some("stop") => break,
                _ => Err("Unknown command; expected load, loadChunk, patch, interactionTransforms, frame, stats or stop".into()),
            }
        };
        let written = match result {
            Ok(reply) => serve_protocol::emit_with_shm(
                &mut out,
                protocol,
                reply,
                correlation.as_ref(),
                frame_shm.as_mut(),
            ),
            Err(error) => serve_protocol::emit_with_shm(
                &mut out,
                protocol,
                Reply::error(error),
                correlation.as_ref(),
                frame_shm.as_mut(),
            ),
        };
        // A dead parent closes the pipe; leave quietly instead of spinning.
        if written.is_err() {
            break;
        }
    }
    out.flush().map_err(|e| e.to_string())?;
    Ok(())
}

fn serve_load(
    message: &serde_json::Value,
    font: &Option<Vec<u8>>,
    gpu: Option<&mut NativeGpu>,
    cpu_tiled: bool,
    engine_slot: &mut Option<Engine>,
    host_slot: &mut Option<TiledFrameHost>,
) -> Result<(), String> {
    let document = message
        .get("document")
        .and_then(|document| document.as_str())
        .ok_or("Load command requires a document string")?;
    let extra = message
        .get("font")
        .and_then(serde_json::Value::as_str)
        .map(|extra| base64::engine::general_purpose::STANDARD.decode(extra))
        .transpose()
        .map_err(|error| error.to_string())?;
    serve_load_document(
        document,
        font.as_deref(),
        extra.as_deref(),
        gpu,
        cpu_tiled,
        engine_slot,
        host_slot,
    )
}

fn serve_load_document(
    document: &str,
    font: Option<&[u8]>,
    extra: Option<&[u8]>,
    gpu: Option<&mut NativeGpu>,
    cpu_tiled: bool,
    engine_slot: &mut Option<Engine>,
    host_slot: &mut Option<TiledFrameHost>,
) -> Result<(), String> {
    let mut engine = Engine::new();
    engine.fonts.enable_local_sketch_ui();
    engine.fonts.enable_local_source_fonts();
    if let Ok(spec) = std::env::var("FUTUREOX_FONT_FALLBACKS") {
        engine.fonts.install_platform_fallbacks_json(&spec);
    }
    if let Some(font) = font {
        engine.load_font(font)?;
    }
    if let Some(extra) = extra {
        engine.load_font(extra)?;
    }
    engine.load_document(document)?;
    if cpu_tiled {
        engine.tiled_renderer_mut().set_flags(RenderFeatureFlags {
            rasterize_concurrently: true,
            ..RenderFeatureFlags::default()
        });
    }
    // The old document's CPU/GPU image residency must not survive into a
    // fresh engine's decode budget or memory ledger. Do this only after the
    // replacement document has loaded successfully.
    if let Some(gpu) = gpu {
        gpu.clear_image_cache();
        gpu.set_memory_ledger(engine.gpu_memory_ledger());
    }
    *host_slot = if cpu_tiled {
        Some(TiledFrameHost::new())
    } else {
        None
    };
    *engine_slot = Some(engine);
    Ok(())
}

fn serve_patch(
    message: &serde_json::Value,
    engine: Option<&mut Engine>,
    host: &mut Option<TiledFrameHost>,
    native_tiles: &mut NativeServeTiles,
) -> Result<Reply, String> {
    let engine = engine.ok_or("Patch requested before a document was loaded")?;
    let patch_str = message
        .get("patch")
        .and_then(serde_json::Value::as_str)
        .ok_or("Patch command requires a patch JSON string")?;
    let patch: futureox_design_kernel::editing::DocumentPatch =
        futureox_design_kernel::scene_store::parse_json_str(patch_str)
            .map_err(|e| format!("Invalid document patch JSON: {e}"))?;
    let damage = engine.apply_document_patch_with_damage(&patch)?;
    let changed =
        damage.full || damage.bounds.is_some() || damage.rects.as_ref().is_some_and(|r| !r.is_empty());
    if changed {
        native_tiles.cache.clear();
        if host.is_some() {
            *host = Some(TiledFrameHost::new());
        }
    }
    Ok(Reply::control(json!({
        "type": "patched",
        "full": damage.full,
        "bounds": damage.bounds,
        "rects": damage.rects,
        "translationOnly": damage.translation_only,
    })))
}

fn serve_interaction_transforms(
    message: &serde_json::Value,
    engine: Option<&mut Engine>,
    host: &mut Option<TiledFrameHost>,
    native_tiles: &mut NativeServeTiles,
) -> Result<Reply, String> {
    let engine = engine.ok_or("Interaction transforms requested before a document was loaded")?;
    let raw = message
        .get("transforms")
        .ok_or("interactionTransforms command requires transforms map")?;
    let parsed: std::collections::BTreeMap<String, [f64; 6]> =
        serde_json::from_value(raw.clone()).map_err(|e| format!("Invalid transforms map: {e}"))?;
    let mut map = std::collections::BTreeMap::new();
    for (id, m) in parsed {
        if m.iter().any(|v| !v.is_finite()) {
            return Err("Non-finite interaction transform value".into());
        }
        map.insert(id, futureox_design_kernel::math::Transform(m));
    }
    let retained = engine.apply_interaction_transforms(&map)?;
    if retained {
        native_tiles.cache.clear();
        if host.is_some() {
            *host = Some(TiledFrameHost::new());
        }
    }
    Ok(Reply::control(json!({
        "type": "interactionTransformsApplied",
        "retained": retained,
    })))
}

fn serve_frame(
    protocol: Protocol,
    message: &serde_json::Value,
    engine: Option<&mut Engine>,
    mut host: Option<&mut TiledFrameHost>,
    gpu: Option<&mut NativeGpu>,
    backend: Option<&str>,
    native_tiles: &mut NativeServeTiles,
    frames: &mut usize,
    total_render_ms: &mut f64,
) -> Result<Reply, String> {
    let engine = engine.ok_or("Frame requested before a document was loaded")?;
    let options_value = message
        .get("options")
        .cloned()
        .ok_or("Frame command requires render options")?;
    let mut options = engine.parse_options(options_value)?;
    if protocol == Protocol::Frb1 {
        serve_protocol::rgba_bytes(options.width.into(), options.height.into())?;
    }
    // The bridge's pan axis shifts the camera before this frame, matching the
    // batch interactive benchmark's pan_step semantics.
    if let Some(pan) = message.get("pan").and_then(|pan| pan.as_f64()) {
        options.view.x += pan;
    }
    let damage: Option<Vec<[f64; 4]>> = match message.get("damage") {
        Some(value) if !value.is_null() => {
            Some(serde_json::from_value(value.clone()).map_err(|e| e.to_string())?)
        }
        _ => None,
    };
    let mut desktop_scene_compiles = None;
    let mut desktop_scene_reuses = None;
    let frame = if let Some(host) = host.as_deref_mut() {
        host.render(engine, &options, damage.as_deref())?
    } else if let Some(gpu) = gpu {
        let served = native_tiles.cache.draw_desktop(
            gpu,
            engine,
            &options,
            damage.as_deref(),
            native_tiles.pan_reuse,
        )?;
        if served.from_tiles {
            let tiled = &native_tiles.cache.stats;
            native_tiles.tiles_rasterised += tiled.tiles_rendered;
            native_tiles.tiles_cached += tiled.tiles_cached;
            native_tiles.unchanged_frames += usize::from(tiled.tiles_rendered == 0);
        } else {
            native_tiles.full_frames += 1;
        }
        desktop_scene_compiles = Some(native_tiles.cache.stats.scene_compiles);
        desktop_scene_reuses = Some(native_tiles.cache.stats.scene_reuses);
        served.frame
    } else {
        let started = Instant::now();
        let rgba = engine.render(&options)?;
        crate::RenderedFrame {
            width: options.width,
            height: options.height,
            rgba,
            linear: None,
            draw_calls: 0,
            submissions: 0,
            peak_texture_bytes: 0,
            render_ms: started.elapsed().as_secs_f64() * 1000.,
            encode_ms: 0.,
            readback_ms: 0.,
        }
    };
    *frames += 1;
    *total_render_ms += frame.render_ms;
    let gpu_memory =
        serde_json::to_value(engine.gpu_memory_breakdown()).map_err(|e| e.to_string())?;
    let mut stats = json!({
        "backend": backend.unwrap_or("cpu"),
        "render_ms": *total_render_ms,
        "last_render_ms": frame.render_ms,
        "draw_calls": frame.draw_calls,
        "submissions": frame.submissions,
        "peak_texture_bytes": frame.peak_texture_bytes,
        "gpu_memory": gpu_memory,
    });
    if let Some(host) = &host {
        let tiled = host.stats();
        stats["frames"] = json!(tiled.frames);
        stats["unchanged_frames"] = json!(tiled.unchanged_frames);
        stats["tiles_rasterised"] = json!(tiled.tiles_rasterised);
        stats["tiles_cached"] = json!(tiled.tiles_cached);
        stats["full_frames"] = json!(tiled.full_frames);
        stats["exact_viewport_reused_frames"] = json!(tiled.exact_viewport_reused_frames);
        stats["exact_viewport_rasterised_frames"] = json!(tiled.exact_viewport_rasterised_frames);
    } else {
        stats["frames"] = json!(*frames);
        stats["unchanged_frames"] = json!(native_tiles.unchanged_frames);
        stats["tiles_rasterised"] = json!(native_tiles.tiles_rasterised);
        stats["tiles_cached"] = json!(native_tiles.tiles_cached);
        stats["full_frames"] = json!(if backend.is_some() {
            native_tiles.full_frames
        } else {
            *frames
        });
        if let (Some(compiles), Some(reuses)) = (desktop_scene_compiles, desktop_scene_reuses) {
            stats["scene_compiles"] = json!(compiles);
            stats["scene_reuses"] = json!(reuses);
        }
    }
    Ok(Reply {
        metadata: json!({
            "type":"frame",
            "width":frame.width,
            "height":frame.height,
            "stats":stats,
        }),
        rgba: Some(frame.rgba),
    })
}

#[cfg(test)]
#[test]
fn serve_frame_reports_exact_viewport_reuse_and_rasterised_stats() {
    let mut engine = Engine::new();
    engine
        .load_document(
            &json!({
                "schemaVersion": 1, "id": "d", "name": "serve-stats",
                "pages": [{"id": "p", "name": "p", "children": ["r"], "background": "#ffffff"}],
                "nodes": {
                    "r": {"id": "r", "kind": "rectangle", "width": 48, "height": 36,
                        "transform": [1, 0, 0, 1, 10, 10],
                        "fills": [{"kind": "solid", "color": "#467aee", "opacity": 0.65}]}
                }
            })
            .to_string(),
        )
        .unwrap();
    let mut host = TiledFrameHost::new();
    let mut native_tiles = NativeServeTiles::default();
    let mut frames = 0;
    let mut total_render_ms = 0.;
    let request = json!({
        "cmd": "frame",
        "options": {
            "pageId": "p",
            "width": 128,
            "height": 96,
            "rasterProfile": "analytic",
            "view": {"x": -11., "y": -7., "zoom": 1.25}
        }
    });

    let first = serve_frame(
        Protocol::Json,
        &request,
        Some(&mut engine),
        Some(&mut host),
        None,
        None,
        &mut native_tiles,
        &mut frames,
        &mut total_render_ms,
    )
    .unwrap();
    assert_eq!(first.metadata["stats"]["frames"], 1);
    assert_eq!(first.metadata["stats"]["full_frames"], 1);
    assert_eq!(
        first.metadata["stats"]["exact_viewport_rasterised_frames"],
        1
    );
    assert_eq!(first.metadata["stats"]["exact_viewport_reused_frames"], 0);
    assert_eq!(first.metadata["stats"]["unchanged_frames"], 0);

    let second = serve_frame(
        Protocol::Json,
        &request,
        Some(&mut engine),
        Some(&mut host),
        None,
        None,
        &mut native_tiles,
        &mut frames,
        &mut total_render_ms,
    )
    .unwrap();
    assert_eq!(second.metadata["stats"]["frames"], 2);
    assert_eq!(second.metadata["stats"]["full_frames"], 2);
    assert_eq!(
        second.metadata["stats"]["exact_viewport_rasterised_frames"],
        2
    );
    assert_eq!(second.metadata["stats"]["exact_viewport_reused_frames"], 0);
    assert_eq!(second.metadata["stats"]["unchanged_frames"], 0);
    assert_eq!(second.rgba, first.rgba);

    let third = serve_frame(
        Protocol::Json,
        &request,
        Some(&mut engine),
        Some(&mut host),
        None,
        None,
        &mut native_tiles,
        &mut frames,
        &mut total_render_ms,
    )
    .unwrap();
    assert_eq!(third.metadata["stats"]["frames"], 3);
    assert_eq!(third.metadata["stats"]["full_frames"], 3);
    assert_eq!(
        third.metadata["stats"]["exact_viewport_rasterised_frames"],
        2
    );
    assert_eq!(third.metadata["stats"]["exact_viewport_reused_frames"], 1);
    assert_eq!(third.metadata["stats"]["unchanged_frames"], 1);
    assert_eq!(third.rgba, first.rgba);

    let mut host_opt = Some(host);
    let moved = serve_interaction_transforms(
        &json!({"cmd": "interactionTransforms", "transforms": {"r": [1, 0, 0, 1, 24, 14]}}),
        Some(&mut engine),
        &mut host_opt,
        &mut native_tiles,
    )
    .unwrap();
    assert_eq!(moved.metadata["retained"], true);
    let after_move = serve_frame(
        Protocol::Json,
        &request,
        Some(&mut engine),
        host_opt.as_mut(),
        None,
        None,
        &mut native_tiles,
        &mut frames,
        &mut total_render_ms,
    )
    .unwrap();
    assert_ne!(after_move.rgba, first.rgba);

    let patched = serve_patch(
        &json!({
            "cmd": "patch",
            "patch": json!({
                "nodes": {
                    "r": {
                        "id": "r", "kind": "rectangle", "width": 48, "height": 36,
                        "transform": [1, 0, 0, 1, 24, 14],
                        "fills": [{"kind": "solid", "color": "#11cc44"}]
                    }
                }
            }).to_string()
        }),
        Some(&mut engine),
        &mut host_opt,
        &mut native_tiles,
    )
    .unwrap();
    assert_eq!(patched.metadata["type"], "patched");
    let after_patch = serve_frame(
        Protocol::Json,
        &request,
        Some(&mut engine),
        host_opt.as_mut(),
        None,
        None,
        &mut native_tiles,
        &mut frames,
        &mut total_render_ms,
    )
    .unwrap();
    assert_ne!(after_patch.rgba, after_move.rgba);
}
