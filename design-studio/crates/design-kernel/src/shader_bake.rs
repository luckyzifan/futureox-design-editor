//! Deterministic CPU rasterization of validated Schema 44 WGSL shaders into
//! bounded PNG data URIs for GPU paints, GPU shader effects, and PDF export.
//! Never modifies `shader_eval.rs`; compiles each shader once per bake.
use crate::{
    color::ColorSettings,
    gpu::GpuPaint,
    math::{Rect, Transform},
    scene::{Document, Effect, Node, Paint},
    shader::ShaderDefinition,
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde::Serialize;
use std::sync::Arc;

const MAX_GPU_MESH_PIXELS: f64 = 2_097_152.0;
const MAX_GPU_SHADER_PIXELS: u64 = 262_144;
const MAX_PDF_SHADER_PIXELS: u64 = 262_144;

/// Compiled GPU image carrier for a node's `kind == "shader"` effect at
/// `GpuNode.effects[index]`.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GpuShaderEffect {
    pub index: usize,
    pub paint: GpuPaint,
}

/// Aspect-preserving bounded pixel dimensions for baking a procedural shader.
pub fn bake_dimensions(
    size: [f64; 2],
    scale: f64,
    min_side: u32,
    max_side: u32,
    max_pixels: u64,
) -> (u32, u32) {
    let min_f = f64::from(min_side.max(8));
    let max_f = f64::from(max_side.max(min_side.max(8)));
    let scale = if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    };
    let mut wf = if size[0].is_finite() && size[0].abs() > 0.0 {
        (size[0].abs() * scale).ceil()
    } else {
        min_f
    };
    let mut hf = if size[1].is_finite() && size[1].abs() > 0.0 {
        (size[1].abs() * scale).ceil()
    } else {
        min_f
    };
    if wf > max_f || hf > max_f {
        let shrink = (max_f / wf.max(hf)).min(1.0);
        wf = (wf * shrink).floor();
        hf = (hf * shrink).floor();
    }
    wf = wf.clamp(min_f, max_f);
    hf = hf.clamp(min_f, max_f);
    let max_px = max_pixels.max(64) as f64;
    if wf * hf > max_px {
        let shrink = (max_px / (wf * hf)).sqrt();
        wf = (wf * shrink).floor().clamp(min_f, max_f);
        hf = (hf * shrink).floor().clamp(min_f, max_f);
    }
    (wf as u32, hf as u32)
}

/// Rasterize one validated WGSL shader to an 8-bit sRGB RGBA PNG data URI.
/// Returns `Ok(None)` when the shader source is admitted by schema validation
/// but outside the CPU evaluator's supported WGSL subset.
pub fn try_rasterize_shader_png_data_uri(
    shader: &ShaderDefinition,
    resolution: [f64; 2],
    width: u32,
    height: u32,
) -> Result<Option<String>, String> {
    let Some(compiled) = crate::shader_eval::CompiledShader::compile(shader) else {
        return Ok(None);
    };
    let max_dim = crate::capacity::mesh_bake_dimension_limit().min(2048);
    let mut w = width.clamp(8, max_dim);
    let mut h = height.clamp(8, max_dim);
    loop {
        let res = [
            if resolution[0].is_finite() && resolution[0] > 0.0 {
                resolution[0]
            } else {
                f64::from(w)
            },
            if resolution[1].is_finite() && resolution[1] > 0.0 {
                resolution[1]
            } else {
                f64::from(h)
            },
        ];
        let mut rgba = Vec::with_capacity((w as usize).saturating_mul(h as usize).saturating_mul(4));
        for y in 0..h {
            let v = (f64::from(y) + 0.5) / f64::from(h);
            for x in 0..w {
                let u = (f64::from(x) + 0.5) / f64::from(w);
                let sample = compiled.sample([u, v], res, 0.0).unwrap_or([0.0; 4]);
                for c in sample {
                    rgba.push((c.clamp(0.0, 1.0) * 255.0).round() as u8);
                }
            }
        }
        let mut encoded = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut encoded, w, h);
            encoder.set_color(png::ColorType::Rgba);
            encoder.set_depth(png::BitDepth::Eight);
            let mut writer = encoder.write_header().map_err(|e| e.to_string())?;
            writer.write_image_data(&rgba).map_err(|e| e.to_string())?;
        }
        let uri = format!("data:image/png;base64,{}", STANDARD.encode(&encoded));
        if uri.len() <= crate::capacity::mesh_data_uri_limit() || (w <= 64 && h <= 64) {
            return Ok(Some(uri));
        }
        w = (w / 2).max(64);
        h = (h / 2).max(64);
    }
}

/// Bake procedural GPU paints (`"mesh"` and `"shader"`) into `"image"` paints
/// so WebGPU, WebGL2, and Native GPU renderers consume one uniform contract.
pub(crate) fn bake_gpu_paint(
    canonical: &mut Paint,
    paint: &Paint,
    inverse: Transform,
    size: [f64; 2],
    color_settings: Option<ColorSettings>,
) -> Result<(), String> {
    if canonical.kind == "mesh" {
        let scale = (1.0 / inverse.max_scale().max(1e-6)).clamp(0.5, 4.0);
        let mut wf = (size[0].abs() * scale).ceil().clamp(64.0, 2048.0);
        let mut hf = (size[1].abs() * scale).ceil().clamp(64.0, 2048.0);
        if wf * hf > MAX_GPU_MESH_PIXELS {
            let shrink = (MAX_GPU_MESH_PIXELS / (wf * hf)).sqrt();
            wf = (wf * shrink).floor().max(64.0);
            hf = (hf * shrink).floor().max(64.0);
        }
        let uri = crate::mesh_gradient::rasterize_mesh_png_data_uri(
            paint,
            color_settings,
            wf as u32,
            hf as u32,
        )?;
        canonical.kind = "image".into();
        canonical.fit = "stretch".into();
        canonical.transform = None;
        canonical.image = Some(Arc::from(uri));
        canonical.mesh = None;
    } else if canonical.kind == "shader" {
        let shader = paint.shader.as_deref().ok_or("Missing shader definition")?;
        let scale = (1.0 / inverse.max_scale().max(1e-6)).clamp(0.5, 2.0);
        let (w, h) = bake_dimensions(size, scale, 32, 512, MAX_GPU_SHADER_PIXELS);
        canonical.shader = None;
        if let Some(uri) = try_rasterize_shader_png_data_uri(shader, size, w, h)? {
            canonical.kind = "image".into();
            canonical.fit = "stretch".into();
            canonical.transform = None;
            canonical.image = Some(Arc::from(uri));
        } else {
            // Mirror CPU SamplePaint: an admitted shader outside the CPU
            // evaluator renders transparent without aborting the whole frame.
            canonical.kind = "solid".into();
            canonical.opacity = 0.0;
            canonical.visible = false;
        }
    }
    Ok(())
}

/// Bake every visible `kind == "shader"` effect on a compiled `GpuNode` into an
/// image-backed `GpuShaderEffect` keyed by its index in `effects`.
pub(crate) fn bake_gpu_shader_effects(
    doc: &Document,
    effects: &[Effect],
    inverse: Transform,
    size: [f64; 2],
    origin: Rect,
    color_settings: Option<ColorSettings>,
) -> Result<Vec<GpuShaderEffect>, String> {
    let mut baked = Vec::new();
    for (index, fx) in effects.iter().enumerate() {
        if !fx.visible || fx.kind != "shader" {
            continue;
        }
        let shader = fx.shader.as_deref().ok_or("Missing shader parameters")?;
        let opacity = fx.opacity.clamp(0.0, 1.0);
        if opacity <= 0.0 || !size.iter().all(|v| v.is_finite() && *v > 0.0) {
            continue;
        }
        let scale = (1.0 / inverse.max_scale().max(1e-6)).clamp(0.5, 2.0);
        let (w, h) = bake_dimensions(size, scale, 32, 512, MAX_GPU_SHADER_PIXELS);
        let Some(uri) = try_rasterize_shader_png_data_uri(shader, size, w, h)? else {
            continue;
        };
        let mut paint = Paint::blank("image");
        paint.visible = true;
        paint.opacity = opacity;
        paint.fit = "stretch".into();
        paint.image = Some(Arc::from(uri));
        let gpu_paint = GpuPaint::new(doc, &paint, inverse, size, origin, false, color_settings)?;
        baked.push(GpuShaderEffect {
            index,
            paint: gpu_paint,
        });
    }
    Ok(baked)
}

/// Bake a `kind == "shader"` paint to an `"image"` paint for PDF export.
/// Fails closed if the shader cannot be evaluated so PDF export never emits an
/// empty fill silently.
pub(crate) fn bake_pdf_shader_paint(paint: &Paint, node: &Node) -> Result<Paint, String> {
    let shader = paint.shader.as_deref().ok_or("Missing shader definition")?;
    let size = [node.width, node.height];
    let (w, h) = bake_dimensions(size, 2.0, 64, 512, MAX_PDF_SHADER_PIXELS);
    let uri = try_rasterize_shader_png_data_uri(shader, size, w, h)?
        .ok_or_else(|| "Use a raster PDF to preserve this shader paint".to_string())?;
    let mut baked = paint.clone();
    baked.kind = "image".into();
    baked.fit = "stretch".into();
    baked.transform = None;
    baked.image = Some(Arc::from(uri));
    baked.shader = None;
    Ok(baked)
}
