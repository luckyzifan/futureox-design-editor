//! Restrict the native shader call graph *before* submitting WGSL to the
//! Windows driver. DXC can inline all the branches before folding an override.
//! Only the built-in shader is parsed. Uniforms select fixed variants and
//! never contribute source text or unbounded cache keys.
use super::{MAX_FLOAT_PAINT_MODE, NativeGpu};
use std::borrow::Cow;

#[cfg(windows)]
mod byte_glass;
mod dx12_resolve;
#[cfg(any(windows, test))]
mod dx12_material;
#[cfg(any(windows, test))]
mod fxc_byte;
#[cfg(windows)]
mod fxc_linear;
mod reachable;
#[cfg(windows)]
mod resolve_bytes;

const FIRST_EXTRA: usize = MAX_FLOAT_PAINT_MODE + 1;
const SOLID: usize = FIRST_EXTRA;
const SOLID_MASKED: usize = SOLID + 1;
const NORMAL: usize = SOLID_MASKED + 1;
const POINT_COPY: usize = NORMAL + 1;
const POINT_COPY_14: usize = POINT_COPY + 1;
const POINT_MASK: usize = POINT_COPY_14 + 1;
const POINT_OVER: usize = POINT_MASK + 1;
const POINT_NORMAL: usize = POINT_OVER + 1;
const TEXTURE: usize = POINT_NORMAL + 1;
const TEXTURE_NORMAL: usize = TEXTURE + 1;
const GLASS: usize = TEXTURE_NORMAL + 1;
const POINT_REPLACE: usize = GLASS + 1;
const GRADIENT: usize = POINT_REPLACE + 1;
const GRADIENT_MASKED: usize = GRADIENT + 1;
const EXACT_TEXTURE_NORMAL: usize = GRADIENT_MASKED + 1;
const EXACT_TEXTURE: usize = EXACT_TEXTURE_NORMAL + 1;
const EXACT_ANALYTIC_GLASS: usize = EXACT_TEXTURE + 1;
const DEVICE_RESOLVE: usize = EXACT_ANALYTIC_GLASS + 1;
// Append the private Windows keys without renumbering existing pipelines.
const NORMAL_REPLACE: usize = DEVICE_RESOLVE + 1;
const BYTE_GRADIENT: usize = NORMAL_REPLACE + 1;
const BYTE_GRADIENT_MASKED: usize = BYTE_GRADIENT + 1;
const LOCAL_BYTE_GLASS: usize = BYTE_GRADIENT_MASKED + 1;
const CAPTURED_BYTE_GLASS: usize = LOCAL_BYTE_GLASS + 1;
const FXC_LINEAR: usize = CAPTURED_BYTE_GLASS + 1;
const FXC_LINEAR_MASKED: usize = FXC_LINEAR + 1;
pub(super) const SLOTS: usize = if cfg!(windows) {
    FXC_LINEAR_MASKED + 1
} else {
    DEVICE_RESOLVE + 1
};
pub(super) struct Sources {
    pub float: Cow<'static, str>,
    pub byte: Cow<'static, str>,
}

// Overlap required cold programs for the same material. On a scalar backdrop
// with at least three logical CPUs the calling thread builds the filter
// while the two paint workers compile. Never publish before both join.
impl super::Frame<'_> {
    pub(crate) fn prepare_glass_texture(
        &self,
        node: &futureox_design_kernel::gpu::GpuNode,
        scalar_filter: Option<(super::Surface, super::Surface)>,
    ) -> Result<(), String> {
        use super::{
            FLOAT_PAINT_OPTIONS, FloatPaintPipelines, VectorPipelineOptions, vector_pipeline_stages,
        };
        let gpu = self.gpu;
        #[cfg(windows)]
        // Dynamic DXC in the sidecar creates a private compiler per stage.
        // Overlap only the two necessary stages on a discrete NVIDIA device.
        // Leave UMA, the shared wgpu DXC compiler and explicit budgets serial.
        let parallel = match gpu.description.shader_compiler.as_deref() {
            Some("fxc") => true,
            None => gpu.residency.nvidia_discrete,
            Some("dynamic-dxc") => {
                gpu.residency.nvidia_discrete
                    && gpu.dx12_artifacts.is_some()
                    && !gpu.ledger.needs_free()
                    && gpu.texture_pool_limit() > 0
                    && std::thread::available_parallelism().is_ok_and(|n| n.get() >= 4)
            }
            _ => false,
        };
        #[cfg(not(windows))]
        let parallel = false;
        if !cfg!(windows)
            || !self.floating
            || gpu.compile_budget.is_some()
            || !parallel
        {
            return Ok(());
        }
        let FloatPaintPipelines::PerMode { layout, by_mode } = &gpu.float_paint else {
            return Ok(());
        };
        let glass = &by_mode[EXACT_ANALYTIC_GLASS];
        let texture = &by_mode[EXACT_TEXTURE_NORMAL];
        if glass.get().is_some()
            || texture.get().is_some()
            || !node.effects.iter().any(|fx| {
                fx.visible
                    && fx.kind == "texture"
                    && fx.texture.is_some()
                    && fx.texture_amount() != 0.
                    && fx.effective_blend() == "normal"
            })
            || !std::thread::available_parallelism().is_ok_and(|n| n.get() > 1)
        {
            return Ok(());
        }
        let device = &gpu.device;
        let cache = gpu.pso_handle();
        let sources = &gpu.programs.sources;
        #[cfg(windows)]
        let artifacts = gpu.dx12_artifacts.as_ref();
        let compile = |mode: usize, slot| -> Result<_, String> {
            let (module, pixel) = sources.specialized_stages(
                device,
                #[cfg(windows)]
                artifacts,
                PaintTarget::Float,
                mode,
                slot,
            )?;
            Ok(vector_pipeline_stages(
                device,
                &module,
                pixel.as_ref(),
                layout,
                VectorPipelineOptions {
                    exact_mode: Some(mode as f64),
                    cache,
                    ..FLOAT_PAINT_OPTIONS
                },
            ))
        };
        let filter = gpu.description.shader_compiler.as_deref() == Some("fxc")
            && scalar_filter.is_some()
            && gpu.float_filter.get().is_none()
            && std::thread::available_parallelism().is_ok_and(|n| n.get() >= 3);
        let start = gpu.begin_lazy_compile()?;
        let (a, b, c, pending) = std::thread::scope(|scope| -> Result<_, String> {
            let task = std::thread::Builder::new()
                .name("win-texture".into())
                .spawn_scoped(scope, || compile(8, EXACT_TEXTURE_NORMAL));
            let optical = filter.then(|| {
                std::thread::Builder::new()
                    .name("win-glass".into())
                    .spawn_scoped(scope, || compile(34, EXACT_ANALYTIC_GLASS))
            });
            let c = filter.then(|| gpu.build_float_filter());
            // The filter generally finishes before the optical compiler.
            // Use the same thread for the next two known scalar passes. Never
            // speculate on a different blend, displaced surface or cache hit.
            let mut pending = Vec::new();
            if matches!(&c, Some((_, false)))
                && let Some(Ok(optical)) = &optical
                && !optical.is_finished()
                && let Some((layer, backdrop)) = scalar_filter
                && node.children.is_empty()
                && !node.passthrough
                && node
                    .effects
                    .iter()
                    .all(|fx| !fx.visible || matches!(fx.kind.as_str(), "glass" | "texture"))
            {
                let normal_fill = node.fills.iter().any(|p| p.visible && p.blend == "normal");
                for (mode, key) in
                    scalar_glass_passes(layer, backdrop, normal_fill, node.blend == "normal")
                {
                    if by_mode[key].get().is_none() {
                        pending.push((key, compile(mode, key)?));
                    }
                }
            }
            let a = match optical {
                Some(Ok(task)) => task.join().map_err(|_| "Windows glass compiler stopped")?,
                _ => compile(34, EXACT_ANALYTIC_GLASS),
            };
            let b = match task {
                Ok(task) => task.join().map_err(|_| "Windows texture compiler stopped")?,
                Err(_) => compile(8, EXACT_TEXTURE_NORMAL),
            };
            Ok((a?, b?, c, pending))
        })?;
        gpu.finish_lazy_compile(
            if !pending.is_empty() {
                "float_glass_texture_composite"
            } else if filter {
                "float_glass_texture_filter"
            } else {
                "float_glass_texture"
            },
            start,
        );
        gpu.check_errors()?;
        if let Some((pipeline, _)) = c {
            gpu.float_filter.get_or_init(|| pipeline);
        }
        for (key, pipeline) in pending {
            by_mode[key].get_or_init(|| pipeline);
        }
        glass.get_or_init(|| a);
        texture.get_or_init(|| b);
        Ok(())
    }
}

// Use the same output and first two input rectangles as compose and
// replace_backdrop. Only these twelve coordinates enter the point proof.
fn scalar_glass_passes(
    layer: super::Surface,
    backdrop: super::Surface,
    normal_fill: bool,
    normal_backdrop: bool,
) -> impl Iterator<Item = (usize, usize)> {
    [(3, layer, normal_fill), (25, backdrop, normal_backdrop)]
        .into_iter()
        .filter_map(move |(mode, target, required)| {
            if !required {
                return None;
            }
            let mut u = super::parameters(target.rect, &[layer, target]);
            u[240] = 1.;
            let key = slot(mode, &u);
            matches!(key, POINT_NORMAL | POINT_REPLACE).then_some((mode, key))
        })
}

#[cfg(any(windows, test))]
impl Sources {
    fn specialize_dxc(
        &mut self,
        backend: wgpu::Backend,
        vendor: u32,
        device_type: wgpu::DeviceType,
        compiler: Option<&str>,
    ) -> Result<(), &'static str> {
        if backend == wgpu::Backend::Dx12
            && vendor == 0x10de
            && device_type == wgpu::DeviceType::DiscreteGpu
            && matches!(compiler, Some("dynamic-dxc" | "static-dxc"))
        {
            // Share the exact single-sampling program with FXC. This also
            // removes the duplicate glass sampler from DXC's inlined IR.
            fxc_samples(self.float.to_mut())?;
            compact_rounded_vectors(self.float.to_mut())?;
            fxc_materials(self.float.to_mut())?;
        }
        if backend == wgpu::Backend::Dx12
            && vendor == 0x8086
            && device_type == wgpu::DeviceType::IntegratedGpu
            && compiler == Some("dynamic-dxc")
        {
            // Preserve Intel's short bilinear accumulators, division and root
            // estimates. Removing their fast paths hurts repeated draws.
            compact_ray_pair(self.float.to_mut())?;
            compact_backdrop(self.float.to_mut())?;
            fxc_materials(self.float.to_mut())?;
            fxc_rounded_ops(self.float.to_mut())?;
        }
        Ok(())
    }

    #[cfg(windows)]
    pub(super) fn for_adapter(
        mut self,
        info: &wgpu::AdapterInfo,
        compiler: Option<&str>,
    ) -> Result<Self, &'static str> {
        self.specialize_dxc(info.backend, info.vendor, info.device_type, compiler)?;
        if matches!(info.backend, wgpu::Backend::Vulkan | wgpu::Backend::Dx12)
            && info.vendor == 0x8086
            && info.device_type == wgpu::DeviceType::IntegratedGpu
        {
            // On Iris Xe, delta - floor(delta) can differ from the CPU by
            // a float step at a displaced texel boundary. Force one RN
            // subtraction per axis before computing bilinear weights.
            // Do this before cache keying, only for the float material pass.
            let phase = "let k:vec2<f32>=delta-floor(delta);";
            let start = self.float.find("fn materialSample(").ok_or(INVALID)?;
            let block = self.float[start..].split_once('}').ok_or(INVALID)?.0;
            let at = start + block.find(phase).ok_or(INVALID)?;
            self.float.to_mut().replace_range(
                at..at + phase.len(),
                "let k:vec2<f32>=vec2<f32>(addRN(delta.x,-floor(delta.x)),addRN(delta.y,-floor(delta.y)));",
            );
        }
        Ok(self)
    }
}

// Windows specializes float and byte passes directly from the source.
// Parse a full module only for generic composition or a fused plane entry.
pub(super) struct Programs {
    sources: Sources,
    glass_spectrum: bool,
    full: [std::cell::OnceCell<wgpu::ShaderModule>; 2],
}

impl Programs {
    pub(super) fn new(device: &wgpu::Device, sources: Sources) -> Self {
        let programs = Self {
            glass_spectrum: cfg!(windows) && sources.float.contains("fn fxcExactGlass("),
            sources,
            full: Default::default(),
        };
        if !cfg!(windows) {
            programs.full(device, false);
            programs.full(device, true);
        }
        programs
    }

    pub(super) fn full(&self, device: &wgpu::Device, byte: bool) -> &wgpu::ShaderModule {
        self.full[usize::from(byte)].get_or_init(|| {
            let source = if byte {
                &self.sources.byte
            } else {
                &self.sources.float
            };
            device.create_shader_module(wgpu::ShaderModuleDescriptor {
                label: Some(if byte {
                    "Byte-surface vector program"
                } else {
                    "Shared self-developed vector WGSL"
                }),
                source: wgpu::ShaderSource::Wgsl(Cow::Borrowed(source)),
            })
        })
    }
}

pub(super) fn sources(
    dx12: bool,
    compiler: Option<&str>,
    zero_phase: bool,
) -> Result<(Sources, String, String), String> {
    use futureox_design_kernel::gpu;
    let shared = || {
        (
            Sources {
                float: Cow::Borrowed(gpu::VECTOR_SHADER),
                byte: Cow::Borrowed(gpu::BYTE_VECTOR_SHADER),
            },
            gpu::area_shader(),
        )
    };
    #[cfg(any(windows, test))]
    let (mut sources, mut area) = if dx12 {
        let d = crate::dx12_shader::sources()?;
        (
            Sources {
                float: d.vector.into(),
                byte: d.byte_vector.into(),
            },
            d.area,
        )
    } else {
        shared()
    };
    #[cfg(not(any(windows, test)))]
    let (mut sources, mut area) = shared();
    if zero_phase {
        sources.byte = sources
            .byte
            .replacen(
                "const SMP_POINT_FAST:bool=false;",
                "const SMP_POINT_FAST:bool=true;",
                1,
            )
            .into();
    }
    let mut filter = gpu::exact_filter_shader();
    if cfg!(windows) || dx12 {
        compact_samples(sources.float.to_mut())?;
        if dx12 {
            dx12_resolve::compact(sources.float.to_mut())?;
        }
        let fxc = dx12 && compiler == Some("fxc");
        if fxc {
            fxc_samples(sources.float.to_mut())?;
            compact_rounded_vectors(sources.float.to_mut())?;
            fxc_materials(sources.float.to_mut())?;
            #[cfg(any(windows, test))]
            fxc_byte::prepare(sources.byte.to_mut())?;
        }
        if dx12 {
            compact_area(&mut area)?;
            // Both compilers use the same exact coverage operations. Even
            // on a pixel cache hit wgpu validates the vertex module, so
            // keep both render targets and remove only unreachable helpers.
            area = reachable::area_source(&area).unwrap_or(area);
        }
        compact_filter(&mut filter, fxc)?;
    }
    Ok((sources, area, filter))
}

// Both native area entry points upload params.values[63].z = 9. Keep
// the trip counts dynamic so FXC and DXC cannot inline four sample classifiers,
// duplicate the 128-bit endpoint calculation or unroll the eight rows.
// Reuse the original scalar tests, cvProduct and ordered interval sum.
fn compact_area(source: &mut String) -> Result<(), &'static str> {
    let start = source.find("fn areaCoverage(").ok_or(INVALID)?;
    let body = &source[start..];
    let samples = body
        .find("let selected:i32=cvSampleIndex();")
        .ok_or(INVALID)?;
    let end = body.find("return sum*0.25;").ok_or(INVALID)?;
    let axes = body
        .find("let x:vec3<u32>=cvAxis(pixel.x,xr,3u);")
        .ok_or(INVALID)?;
    let product = body.find("return cvProduct(x,y);").ok_or(INVALID)?;
    let rows = body.find("row<8u;").ok_or(INVALID)?;
    if !(samples < end && end < axes && axes < product && product < rows)
        || !body[axes..product].contains("let y:vec3<u32>=cvAxis(pixel.y,yr,5u);")
        || !body[samples..end].contains("sampleCoverage4WithHeader(pixel,header)")
    {
        return Err(INVALID);
    }
    source.replace_range(
        start + rows..start + rows + "row<8u;".len(),
        "row<min(u32(params.values[63].z),8u);",
    );
    source.replace_range(
        start + axes..start + product,
        "var x=vec3<u32>(0);var y=vec3<u32>(0);
  for(var axis=0u;axis<min(u32(params.values[63].z),2u);axis++){
   let width=cvAxis(pixel[axis],select(xr,yr,axis==1u),3u+2u*axis);
   if(axis==0u){x=width;}else{y=width;}
  }
  ",
    );
    source.replace_range(
        start + samples..start + end,
        "let selected:i32=cvSampleIndex();
  var sum:f32=0.;
  for(var i=0u;i<min(u32(params.values[63].z),4u);i++){
   let index=select(i,u32(max(0,selected-1)),selected>0);
   let sample=sampleCoverageWithHeader(pixel,index,header);
   if(selected>0){return sample;}
   sum=sum+sample;
  }
  ",
    );
    // The four-output entry does not use the averaged result above. If left
    // intact, FXC inlines four full sets of interval and endpoint tests here.
    let from = "c=sampleCoverage4WithHeader(pixel,header);";
    let planes = source.find("fn areaPlanesFragment(").ok_or(INVALID)?;
    let at = source[planes..].find(from).ok_or(INVALID)? + planes;
    source.replace_range(
        at..at + from.len(),
        "
   for(var plane=0u;plane<min(u32(params.values[63].z),4u);plane++){
    let value=sampleCoverageWithHeader(pixel,plane,header);
    c=select(c,vec4<f32>(value),vec4<bool>(plane==0u,plane==1u,plane==2u,plane==3u));
   }",
    );
    // The four-target entry has already tested the same header and bounds.
    // A call back into areaCoverage here would inline the entire classifier
    // a second time. Share only the exact interval / rectangle tail.
    let guard = "if(header.x==3.||header.x==4.||header.x==5.){";
    let fallback = "else{c=vec4<f32>(areaCoverage(pixel));}";
    let (_, scalar) = source[start..].split_once(guard).ok_or(INVALID)?;
    let (_, tail) = take_block(scalar)?;
    if !tail.trim_start().starts_with("if(header.x==1.){") {
        return Err(INVALID);
    }
    let split = source.len() - tail.len();
    let (_, planes) = source.split_once("fn areaPlanesFragment(").ok_or(INVALID)?;
    let (_, branch) = planes.split_once(guard).ok_or(INVALID)?;
    let (_, rest) = take_block(branch)?;
    let rest = rest.trim_start();
    if !rest.starts_with(fallback)
        || !planes.contains("let header:vec4<f32>=cvFetch(0u);")
        || !planes.contains("if(header.x!=2.&&pixel.x>=0&&pixel.y>=0&&f32(pixel.x)<header.z&&f32(pixel.y)<header.w){")
    {
        return Err(INVALID);
    }
    let at = source.len() - rest.len();
    source.replace_range(at..at + fallback.len(), "else{c=vec4<f32>(intervalCoverage(pixel,header));}");
    source.insert_str(split, "\n return intervalCoverage(pixel,header);\n}\nfn intervalCoverage(pixel:vec2<i32>,header:vec4<f32>)->f32{");
    Ok(())
}

fn slot(mode: usize, u: &[f32; 256]) -> usize {
    // These operations sample only at p = fragment.xy + output.origin.
    // Integer origins and small extents leave the pixel centre exactly
    // representable after both adds/subtracts (|p - origin| <= 3 * 2^20).
    let point = matches!(mode, 0 | 3 | 14 | 15 | 25)
        && u[240] == 1.
        && u[..12]
            .iter()
            .all(|v| v.abs() <= 1_048_576. && v.fract() == 0.);
    let ordinary_gradient = matches!(u[28], 1. | 2. | 4. | 5.) && u[199] != -1. && u[34] >= 0.;
    let gradient = ordinary_gradient && u[240] == 1.;
    let byte_gradient = cfg!(windows) && ordinary_gradient && u[240] == 0.;
    match mode {
        24 if u[240] == 0. && u[253] == 0. => DEVICE_RESOLVE,
        2 if gradient => GRADIENT,
        16 if gradient => GRADIENT_MASKED,
        2 if byte_gradient => BYTE_GRADIENT,
        16 if byte_gradient => BYTE_GRADIENT_MASKED,
        2 if u[28] == 0. => SOLID,
        16 if u[28] == 0. => SOLID_MASKED,
        34 if u[240] == 1. && u[46] == 3. && u[47] == 8. => EXACT_ANALYTIC_GLASS,
        #[cfg(windows)]
        34 if u[240] == 0. && u[253] == 0. && u[46] == 3. && u[47] == 8. => match u[48] {
            0. => LOCAL_BYTE_GLASS,
            1. => CAPTURED_BYTE_GLASS,
            _ => mode,
        },
        8 if u[240] == 1. && u[42] > 0.5 && u[46] == 0. => EXACT_TEXTURE_NORMAL,
        8 if u[240] == 1. && u[42] > 0.5 => EXACT_TEXTURE,
        8 if u[42] > 0.5 && u[46] == 0. => TEXTURE_NORMAL,
        8 if u[42] > 0.5 => TEXTURE,
        11 if u[43] > 0.5 => GLASS,
        0 if point => POINT_COPY,
        14 if point => POINT_COPY_14,
        15 if point => POINT_MASK,
        25 if point && u[17] == 0. => POINT_REPLACE,
        // Normal blending does not imply point sampling. Keep all four taps
        // for fractional origins and for the separate byte compositor.
        #[cfg(windows)]
        25 if u[17] == 0. => NORMAL_REPLACE,
        3 if point && u[17] == 0. => POINT_NORMAL,
        3 if point => POINT_OVER,
        3 if u[17] == 0. => NORMAL,
        _ => mode,
    }
}

const INVALID: &str = "Unexpected native compositor WGSL layout";

// Only eliminate positive equality tests in shade's dispatch chain.
// For mixed conditions the original predicate still runs in the shader.
fn matches_mode(condition: &str, mode: usize) -> bool {
    // The only OR inside a compound predicate is the mode-3 opacity test.
    // Do not split its parenthesized alternatives into independent modes.
    if condition == "mode==3&&u(60).x<0.5&&u(4).z<1.&&(u(4).y==1.||u(4).y==2.)" {
        return mode == 3;
    }
    condition.split("||").any(|alternative| {
        let guard = alternative
            .strip_prefix("BYTE_SURFACE&&")
            .unwrap_or(alternative);
        let first = guard.split("&&").next().unwrap_or_default();
        first
            .strip_prefix("mode==")
            .and_then(|id| id.parse::<usize>().ok())
            .is_none_or(|value| value == mode)
    })
}

pub(super) fn take_block(source: &str) -> Result<(&str, &str), &'static str> {
    let mut depth = 1;
    let mut comment = false;
    let bytes = source.as_bytes();
    for (i, &byte) in bytes.iter().enumerate() {
        if comment {
            comment = byte != b'\n';
            continue;
        }
        match byte {
            b'/' if bytes.get(i + 1) == Some(&b'/') => comment = true,
            b'{' => depth += 1,
            b'}' => {
                depth -= 1;
                if depth == 0 {
                    return Ok((&source[..i], &source[i + 1..]));
                }
            }
            _ => {}
        }
    }
    Err(INVALID)
}

// A byte gradient has its own stop lookup, premultiplication and rounding.
// Keep these operations verbatim. In particular it cannot reuse the managed
// gradient path. Reject unknown source shapes instead of dropping new logic.
fn byte_gradient_body(block: &str, out: &mut String) -> Result<(), &'static str> {
    let (prefix, rest) = block
        .split_once("if(sketch){paint=sketchGradientPaint(q);}")
        .ok_or(INVALID)?;
    let guard = "if(!sketch&&(kind==1||kind==2||kind==4||kind==5)&&u(60).x<0.5){";
    let (body, rest) = take_block(rest.trim_start().strip_prefix(guard).ok_or(INVALID)?)?;
    let (before, perceptual) = body.split_once("if(u(8).z<0.){").ok_or(INVALID)?;
    let (_, after) = take_block(perceptual)?;
    let after = after.strip_prefix("else ").ok_or(INVALID)?;
    let (_, rest) = take_block(
        rest.trim_start()
            .strip_prefix("if(u(60).x>0.5){")
            .ok_or(INVALID)?,
    )?;
    let (_, tail) = take_block(
        rest.trim_start()
            .strip_prefix("if(kind==3){")
            .ok_or(INVALID)?,
    )?;
    if !prefix
        .trim_end()
        .ends_with("let sketch=kind==1&&u(49).w==-1.;")
        || !after.starts_with("if(bytePaint){")
        || !tail
            .trim_start()
            .starts_with("if(u(46).w>0.5){paint=round(paint")
    {
        return Err(INVALID);
    }
    for part in [prefix, guard, before, after, "}", tail] {
        out.push_str(part);
    }
    Ok(())
}

fn dispatch(
    mut body: &str,
    mode: usize,
    slot: usize,
    out: &mut String,
) -> Result<(), &'static str> {
    loop {
        body = body.trim();
        if body.is_empty() || body == "return vec4<f32>(0);" {
            out.push_str(body);
            return Ok(());
        }
        if let Some(comment) = body.strip_prefix("//") {
            body = comment.split_once('\n').ok_or(INVALID)?.1;
            continue;
        }
        let (condition, rest) = body
            .strip_prefix("if(")
            .and_then(|s| s.split_once("){"))
            .ok_or(INVALID)?;
        let (block, tail) = take_block(rest)?;
        body = tail;
        // DXC inlines the entire software byte resolve before it folds
        // BYTE_SURFACE. The managed DX12 helper is emitted only for a
        // verified constant-false byte flag. Keep the generic path intact.
        if condition == "BYTE_SURFACE&&mode==24" && out.contains("fn resolvePlanes(") {
            continue;
        }
        if !matches_mode(condition, mode)
            || matches!(condition, "mode==8&&u(10).z>0.5" | "mode==11&&u(10).w>0.5")
        {
            continue;
        }
        out.push_str("if(");
        out.push_str(condition);
        out.push_str("){");
        if condition == "u(60).x>0.5" {
            dispatch(block, mode, slot, out)?;
        } else if matches!(
            slot,
            BYTE_GRADIENT | BYTE_GRADIENT_MASKED | FXC_LINEAR | FXC_LINEAR_MASKED
        ) && condition == "mode==2||mode==16"
        {
            byte_gradient_body(block, out)?;
        } else if matches!(slot, GRADIENT | GRADIENT_MASKED) && condition == "mode==2||mode==16" {
            // The managed address field has already evaluated the gradient.
            // No byte rasterizer or projective image path is reachable here.
            let (_, gradient) = block
                .split_once("if(!sketch&&(kind==1||kind==2||kind==4||kind==5)){")
                .ok_or(INVALID)?;
            let (operation, _) = take_block(gradient)?;
            let (_, end) = block
                .rsplit_once("if(u(46).w>0.5){paint=round(paint")
                .ok_or(INVALID)?;
            out.push_str("let opacity=u(8).x;var paint=vec4<f32>(0);");
            out.push_str(operation);
            out.push_str("if(u(46).w>0.5){paint=round(paint");
            out.push_str(end);
        } else if matches!(slot, SOLID | SOLID_MASKED) && condition == "mode==2||mode==16" {
            // Keep the shared program's paint calculation, mask, opacity,
            // software rounding and exact managed multiply in original order.
            let (head, kinds) = block.split_once("let sketch=").ok_or(INVALID)?;
            let (managed, _) = kinds
                .split_once("if(!sketch&&(kind==1||kind==2||kind==4||kind==5)){")
                .ok_or(INVALID)?;
            let (_, solid_body) = managed.rsplit_once("if(u(60).x>0.5){").ok_or(INVALID)?;
            let (_, end) = block
                .rsplit_once("if(u(46).w>0.5){paint=round(paint")
                .ok_or(INVALID)?;
            out.push_str(head);
            out.push_str("if(u(60).x>0.5){");
            out.push_str(solid_body);
            out.push_str("}if(u(46).w>0.5){paint=round(paint");
            out.push_str(end);
        } else {
            out.push_str(block);
        }
        out.push_str("}\n");
    }
}

// Only float draws with the host's exact sampling flag enter these slots.
// Keep the coordinate calculation and all four taps, including non-finite
// neighbours. The alternate path expands sixteen rounded adds/multiplies
// per sample even though its uniform predicate is already known.
fn exact_material_sample(source: &mut String) -> Result<(), &'static str> {
    let function = source.find("fn materialSample(").ok_or(INVALID)?;
    let first = function + source[function..].find('{').ok_or(INVALID)? + 1;
    let (body, _) = take_block(&source[first..])?;
    let (loads, branch) = body.split_once("if(u(60).x>0.5){").ok_or(INVALID)?;
    let (exact, _) = take_block(branch)?;
    if !exact.starts_with("return bsBilinear4(") {
        return Err(INVALID);
    }
    source.replace_range(first + loads.len()..first + body.len(), &exact.to_owned());
    Ok(())
}

fn specialize(source: &str, mode: usize, slot: usize) -> Result<String, &'static str> {
    let start = source.find("fn shade(").ok_or(INVALID)?;
    let first = start
        + source[start..]
            .find("COMPOSITOR_MODE>=0);")
            .ok_or(INVALID)?
        + "COMPOSITOR_MODE>=0);".len();
    let (body, after) = take_block(&source[first..])?;
    let mut out = String::from(&source[..first]);
    match slot {
        EXACT_ANALYTIC_GLASS if source.contains("fn fxcExactGlass(") => {
            if mode != 34 || !body.contains("if(mode==34){return analyticGlass(p);}") {
                return Err(INVALID);
            }
            out.push_str("return fxcExactGlass(p);");
        }
        TEXTURE_NORMAL | TEXTURE | EXACT_TEXTURE_NORMAL | EXACT_TEXTURE
            if body.contains("if(mode==8&&u(10).z>0.5){return materialTexture(p);}") =>
        {
            out.push_str("return materialTexture(p);")
        }
        GLASS if body.contains("if(mode==11&&u(10).w>0.5){return materialGlass(p);}") => {
            out.push_str("return materialGlass(p);")
        }
        TEXTURE_NORMAL | TEXTURE | EXACT_TEXTURE_NORMAL | EXACT_TEXTURE | GLASS => {
            return Err(INVALID);
        }
        // Mode 31 normally uses the independent analytic area pipeline.
        // Only a proven FXC rectangle enters this slot. Its edge fractions
        // have at most 12 bits, so the product fits binary32 exactly.
        31 if mode == 31 => {
            out.push_str(
                "let cell=floor(p-u(0).xy);
                 let lo=clamp(u(9).xy-cell,vec2<f32>(0.),vec2<f32>(1.));
                 let hi=clamp(u(9).zw-cell,vec2<f32>(0.),vec2<f32>(1.));
                 let extent=hi-lo;
                 return vec4<f32>(extent.x*extent.y);",
            );
        }
        DEVICE_RESOLVE => {
            // Byte device resolve has neither managed samples nor the
            // software raster flag. Preserve the shader's coordinate math.
            let (_, rest) = body
                .split_once("if(BYTE_SURFACE&&mode==24){")
                .ok_or(INVALID)?;
            let (resolve, _) = take_block(rest)?;
            if mode != 24 || !resolve.contains("return figmaSpatialResolve(q);") {
                return Err(INVALID);
            }
            out.push_str(resolve);
        }
        _ => dispatch(body, mode, slot, &mut out)?,
    }
    if !out[first..].contains("return ") {
        return Err(INVALID);
    }
    out.push('}');
    out.push_str(after);
    #[cfg(windows)]
    if matches!(slot, FXC_LINEAR | FXC_LINEAR_MASKED) {
        fxc_linear::restrict(&mut out, mode, slot)?;
        // These slots require u(60).x == 0. The final managed multiply
        // otherwise keeps four copies of binary32 arithmetic alive in FXC.
        fxc_byte::linear_mask(&mut out)?;
    }
    #[cfg(windows)]
    if matches!(slot, LOCAL_BYTE_GLASS | CAPTURED_BYTE_GLASS) {
        if mode != 34 {
            return Err(INVALID);
        }
        byte_glass::specialize(&mut out, slot == CAPTURED_BYTE_GLASS)?;
    }
    if slot == DEVICE_RESOLVE {
        #[cfg(windows)]
        resolve_bytes::prepare(&mut out)?;
        let (head, rest) = out.split_once("fn figmaSpatialResolve(").ok_or(INVALID)?;
        let (signature, body) = rest.split_once('{').ok_or(INVALID)?;
        let start = head.len() + "fn figmaSpatialResolve(".len() + signature.len() + 1;
        let software = body
            .trim_start()
            .strip_prefix("if(softwareRasterByte()){")
            .ok_or(INVALID)?;
        let (_, device) = take_block(software)?;
        let device = device.trim_start();
        if !device.starts_with("return figmaFourPass(figmaDevicePair(")
            && !device.starts_with("return fxcDeviceFourPass(figmaDevicePair(")
        {
            return Err(INVALID);
        }
        out.replace_range(start..out.len() - device.len(), "");
        #[cfg(any(windows, test))]
        if out.contains("fn fxcDeviceFourPass(") {
            fxc_byte::compact_export(&mut out)?;
        }
    }
    if mode == 12 || matches!(slot, NORMAL | POINT_NORMAL | POINT_REPLACE | NORMAL_REPLACE) {
        // Background grid and normal source-over never call a blend mode.
        // Retain the exact alpha exits, addRN and mulRN operation order.
        let start = out.find("fn over(").ok_or(INVALID)?;
        let begin = start + out[start..].find('{').ok_or(INVALID)? + 1;
        let (over, _) = take_block(&out[begin..])?;
        let from = over.find("if(s.a<=0.)").ok_or(INVALID)?;
        let (exits, rest) = over[from..].split_once("if(mode==0){").ok_or(INVALID)?;
        let (normal, _) = take_block(rest)?;
        out.replace_range(begin..begin + over.len(), &format!("{exits}{normal}"));
    }
    if matches!(slot, GRADIENT | GRADIENT_MASKED) {
        let start = out
            .find("if(u(8).z<0.){return sketchPerceptual(")
            .ok_or(INVALID)?;
        let end = start + out[start..].find('}').ok_or(INVALID)? + 1;
        out.replace_range(start..end, "");
    }
    if matches!(
        slot,
        EXACT_TEXTURE_NORMAL | EXACT_TEXTURE | EXACT_ANALYTIC_GLASS
    ) {
        exact_material_sample(&mut out)?;
    }
    if matches!(slot, TEXTURE_NORMAL | EXACT_TEXTURE_NORMAL) {
        let at = out.find("fn textureBlendPixel(").ok_or(INVALID)?;
        let start = at + out[at..].find('{').ok_or(INVALID)? + 1;
        let (block, _) = take_block(&out[start..])?;
        out.replace_range(start..start + block.len(), "return sampled;");
    }
    if matches!(
        slot,
        POINT_COPY | POINT_COPY_14 | POINT_MASK | POINT_OVER | POINT_NORMAL | POINT_REPLACE
    ) {
        // Use the exact k=(0,0) branch, including signed zero and non-finite
        // neighbours, rather than assuming a single texture load is exact.
        let begin = out.find("fn smp(").ok_or(INVALID)?;
        let call = begin + out[begin..].find("bsBilinear4(").ok_or(INVALID)?;
        let end = call
            + out[call..]
                .find(",k,u32(u(63).w),u32(u(63).z))")
                .ok_or(INVALID)?;
        out.replace_range(end..end + ",k,u32(u(63).w),u32(u(63).z)".len(), "");
        out.replace_range(call..call + "bsBilinear4".len(), "bsCorner4");
    }
    Ok(out)
}

#[cfg(all(windows, test))]
mod exact_round_tests;
#[cfg(test)]
mod tests;

// The host always uploads termCount=9 (u(63).z). Keep the channel bound
// dynamic to prevent compilers from cloning the exact scalar accumulators
// four times. All channels still use the original taps, weights and order.
fn compact_samples(source: &mut String) -> Result<(), &'static str> {
    let function = source.find("fn bsBilinear4(").ok_or(INVALID)?;
    let first = function + source[function..].find('{').ok_or(INVALID)? + 1;
    let (block, _) = take_block(&source[first..])?;
    let (head, tail) = block.rsplit_once("return vec4<f32>(").ok_or(INVALID)?;
    if tail.matches("bsBilinearWithWeights(").count() != 4 {
        return Err(INVALID);
    }
    source.replace_range(first+head.len()..first+block.len(), "
 var rgba=vec4<f32>(0);
 for(var i=0u;i<min(termCount,4u);i++){
  rgba[i]=bsBilinearWithWeights(vec4<f32>(a[i],b[i],c[i],d[i]),k.x,k.y,x,y,w0,w1,w2,w3,hasWeights,wordLimit,termCount);
 }
 return rgba;
");
    Ok(())
}

// A dispersed glass ray samples the chosen channel and alpha. Keep the
// integer corner shortcut and weight setup intact, but give FXC only one
// copy of the full wide accumulator. As in compact_samples, termCount is 9.
fn compact_ray_pair(source: &mut String) -> Result<(), &'static str> {
    let function = source.find("fn bsBilinearChannelAlpha(").ok_or(INVALID)?;
    let first = function + source[function..].find('{').ok_or(INVALID)? + 1;
    let (block, _) = take_block(&source[first..])?;
    let (head, tail) = block.rsplit_once("return vec2<f32>(").ok_or(INVALID)?;
    let channel = "bsBilinearWithWeights(vec4<f32>(a[channel],b[channel],c[channel],d[channel]),k.x,k.y,x,y,w0,w1,w2,w3,hasWeights,wordLimit,termCount)";
    let alpha = channel.replace("[channel]", ".w");
    if tail.split_whitespace().collect::<String>() != format!("{channel},{alpha});") {
        return Err(INVALID);
    }
    let call = channel.replace("[channel]", "[lane]");
    source.replace_range(
        first + head.len()..first + block.len(),
        &format!(
            "
 var pair=vec2<f32>(0);
 for(var i=0u;i<min(termCount,2u);i++){{
  let lane=select(channel,3u,i==1u);
  let value={call};
  pair=select(pair,vec2<f32>(value),vec2<bool>(i==0u,i==1u));
 }}
 return pair;
"
        ),
    );
    Ok(())
}

// FXC inlines every binary32 rounding step. Substitute just add and
// multiply, keeping the shared packRN for all other callers (including FMA).
fn fxc_rounded_ops(source: &mut String) -> Result<(), &'static str> {
    let begin = source.find("fn addRN(a:f32,b:f32)->f32{").ok_or(INVALID)?;
    let end = source.find("fn addRN4(").ok_or(INVALID)?;
    let helpers = source.get(begin..end).ok_or(INVALID)?;
    if helpers.matches("fn ").count() != 2
        || !helpers.contains("fn mulRN(a:f32,b:f32)->f32{")
        || helpers.matches("return packRN(").count() != 2
    {
        return Err(INVALID);
    }
    source.replace_range(begin..end, include_str!("../dx12/fxc-round.wgsl"));
    Ok(())
}

fn fxc_samples(source: &mut String) -> Result<(), &'static str> {
    compact_ray_pair(source)?;
    fxc_rounded_ops(source)?;
    // A dynamic vector store inside a second sampling loop forces FXC to
    // unroll the entire outer loop (X3511). Keep it a masked register write.
    let start = source
        .find("rgba[i]=bsBilinearWithWeights(")
        .ok_or(INVALID)?;
    let end = start + source[start..].find(';').ok_or(INVALID)?;
    let sample = &source[start + "rgba[i]=".len()..end];
    source.replace_range(
        start..end,
        &format!("rgba=select(rgba,vec4<f32>({sample}),vec4<bool>(i==0u,i==1u,i==2u,i==3u))"),
    );
    // The optional short accumulators are only fast paths. FXC expands
    // their complete arithmetic at every call site, even on untaken paths.
    let first = source.find("fn bsBilinearWithWeights(").ok_or(INVALID)?;
    let start = first
        + source[first..]
            .find("if(wordLimit==19u&&termCount==9u){")
            .ok_or(INVALID)?;
    let end = start
        + source[start..]
            .find("return bsBilinearWide(")
            .ok_or(INVALID)?;
    source.replace_range(start..end, "");
    let start = source.find("part<6u;").ok_or(INVALID)?;
    source.replace_range(start..start + "part<6u;".len(), "part<min(termCount,6u);");
    compact_division(source)?;
    compact_root(source)?;
    compact_backdrop(source)
}

fn compact_division(source: &mut String) -> Result<(), &'static str> {
    // FXC unrolls both estimate correction ladders before it falls back to
    // exact division / root search. Use the canonical integer algorithms,
    // keeping the trip counts dynamic (19 limbs and 9 terms on the host).
    let first = source.find("fn divideRN(").ok_or(INVALID)?;
    let begin = first
        + source[first..]
            .find("let scaled=wideMultiply(numerator,")
            .ok_or(INVALID)?;
    let end = begin
        + source[begin..]
            .find("remainder=numerator-denominator;")
            .ok_or(INVALID)?;
    source.replace_range(begin..end, "var remainder:u32;var mantissa:u32; {");
    let start = source.find("for(var bit=22;bit>=0;").ok_or(INVALID)?;
    source.replace_range(
        start..start + "for(var bit=22;".len(),
        "for(var bit=i32(u(63).w)+3;",
    );
    Ok(())
}

fn compact_root(source: &mut String) -> Result<(), &'static str> {
    let first = source.find("fn materialRoot5(").ok_or(INVALID)?;
    let start = first + source[first..].find('{').ok_or(INVALID)? + 1;
    let (body, _) = take_block(&source[start..])?;
    let begin = body.find("var lo:u32=0u;").ok_or(INVALID)?;
    if !body.contains("if(matPowerCompareBits(mid,a)<=0)")
        || !body.contains("matPowerCompare(2u*m+1u,e-151,a)")
        || !body.contains("cmp<0||(cmp==0&&(lo&1u)!=0u)")
    {
        return Err(INVALID);
    }
    source.replace_range(
        start + begin..start + body.len(),
        include_str!("../dx12/fxc-root5.wgsl"),
    );
    Ok(())
}

// The first mode-26 branch is inside the exact float dispatch. The byte
// and legacy branches retain their own sampling and rounding contracts.
fn compact_backdrop(source: &mut String) -> Result<(), &'static str> {
    let shade = source.find("fn shade(").ok_or(INVALID)?;
    let exact =
        shade + source[shade..].find("if(u(60).x>0.5){").ok_or(INVALID)? + "if(u(60).x>0.5){".len();
    let (cases, _) = take_block(&source[exact..])?;
    let mode = "if(mode==26){";
    let start = exact + cases.find(mode).ok_or(INVALID)? + mode.len();
    let (body, _) = take_block(&source[start..])?;
    if !source.contains("const SMP_POINT_INSTRUMENT:i32=0;")
        || !body.starts_with("let q=rotatedBackdropPoint(p);if(u(13).y>0.5){let s=smp(sourceA,q,u(1));")
        || !body.contains("if(u(13).w>0.5){let c=at(sourceB,p,u(2)).a;return mulRN4(s,vec4<f32>(mulRN(c,c)));}")
        || !body.ends_with("return meanFourRN(smp(sourceA,q,u(1)),smp(sourceB,q,u(2)),smp(sourceC,q,u(3)),smp(sourceD,q,u(1)));")
    {
        return Err(INVALID);
    }
    source.replace_range(start..start + body.len(), "return fxcBackdrop(p);");
    source.insert_str(shade, include_str!("../dx12/fxc-backdrop.wgsl"));
    Ok(())
}

// FXC inlines the full integer rounding code at every call. Use the same
// scalar helper for each component, with the host term count (9) keeping
// the loop dynamic and a masked register write preventing forced unrolling.
fn compact_rounded_vectors(source: &mut String) -> Result<(), &'static str> {
    for op in ["addRN", "mulRN"] {
        let body =
            format!("return vec4<f32>({op}(a.x,b.x),{op}(a.y,b.y),{op}(a.z,b.z),{op}(a.w,b.w));");
        let signature = format!("fn {op}4(a:vec4<f32>,b:vec4<f32>)->vec4<f32>{{");
        let expected = format!("{signature}{body}}}");
        if source.matches(&expected).count() != 1 {
            return Err(INVALID);
        }
        let first = source.find(&expected).ok_or(INVALID)? + signature.len();
        source.replace_range(
            first..first + body.len(),
            &format!(
                "
 var result=vec4<f32>(0);
 for(var lane=0u;lane<min(u32(u(63).z),4u);lane++){{
  let value={op}(a[lane],b[lane]);
  result=select(result,vec4<f32>(value),vec4<bool>(lane==0u,lane==1u,lane==2u,lane==3u));
 }}
 return result;"
            ),
        );
    }
    Ok(())
}

// The specialized glass programs reserve rows 16..24. Round each
// product and sum independently, including the eight weights in tap order.
// The uniform block belongs to one draw, even on a pipeline cache hit.
fn prepare_glass_spectrum(u: &mut [f32; 256], captured: bool) {
    let dispersion = u[40];
    let mut weights = 0.0_f32;
    for tap in 0..8 {
        let t = if captured {
            (tap as f32).mul_add(0.14285715_f32, -0.5)
        } else {
            (tap as f32 * 0.14285715_f32) - 0.5
        };
        let weight = 1. - (t * 2.).abs();
        let row = 64 + tap * 4;
        for channel in 0..3 {
            let phase = t + (0.5 - channel as f32 * 0.5);
            u[row + channel] = 1. + phase * dispersion;
        }
        u[row + 3] = weight;
        weights += weight;
    }
    u[96] = weights;
}

// Use one static sampling site in FXC and the specialized DXC float
// program. Keep the field decoding and the original scalar arithmetic.
fn compact_texture(source: &mut String) -> Result<(), &'static str> {
    if !source.contains("const BYTE_SURFACE:bool=false;") {
        return Err(INVALID);
    }
    let texture = source.find("fn materialTexture(").ok_or(INVALID)?;
    let start = texture + source[texture..].find('{').ok_or(INVALID)? + 1;
    let (body, _) = take_block(&source[start..])?;
    if body.matches("materialSample(").count() != 2
        || !body.contains("mulRN(materialRoot5(original.a),materialRoot5(first.a))")
        || !body.contains("return textureBlendPixel(original,original);")
    {
        return Err(INVALID);
    }
    source.replace_range(
        start..start + body.len(),
        include_str!("../dx12/fxc-texture.wgsl"),
    );
    Ok(())
}

fn fxc_materials(source: &mut String) -> Result<(), &'static str> {
    compact_texture(source)?;
    let glass = source.find("fn analyticGlass(").ok_or(INVALID)?;
    let start = glass + source[glass..].find('{').ok_or(INVALID)? + 1;
    let (body, _) = take_block(&source[start..])?;
    let (field, rays) = body.split_once("var sharedRay:").ok_or(INVALID)?;
    if !field.contains("let sameRay:")
        || !field.contains("let capturedSpectrum:bool=BYTE_SURFACE&&u(12).x>0.5;")
        || !rays.contains("else{t=addRN(mulRN(f32(tap),0.14285715),-0.5);}")
        || !rays.contains("let weight:f32=addRN(1.,-abs(mulRN(t,2.)));")
        || !rays.contains("let phase:f32=addRN(t,addRN(0.5,-mulRN(f32(channel),0.5)));")
        || !rays.contains(
            "opticalRayChannelAlpha(p,field.xy,addRN(1.,mulRN(phase,dispersion)),channel)",
        )
        || !rays.contains("result=applyGlassTint(result);")
    {
        return Err(INVALID);
    }
    let specialized = format!(
        "fn fxcExactGlass(p:vec2<f32>)->vec4<f32>{{{field}\n{}\n}}\n",
        include_str!("../dx12/fxc-glass.wgsl")
    );
    source.insert_str(glass, &specialized);
    Ok(())
}

fn compact_filter(source: &mut String, fxc: bool) -> Result<(), &'static str> {
    if fxc {
        // No constant unrolling of wide integer multiplication and 24-bit
        // long division. The same host supplies 9 terms and 19 limbs here.
        let rf = source.find("fn rfChannel(").ok_or(INVALID)?;
        for (fixed, dynamic) in [
            ("part<4u;", "part<min(u32(u(63).z),4u);"),
            ("stage<2u;", "stage<min(u32(u(63).z),2u);"),
            ("bit:i32=23;", "bit:i32=i32(u(63).w)+4;"),
        ] {
            let at = rf + source[rf..].find(fixed).ok_or(INVALID)?;
            source.replace_range(at..at + fixed.len(), dynamic);
        }
    }
    let first = source
        .find("return vec4<f32>(exactFilterChannel(")
        .ok_or(INVALID)?;
    let end = first + source[first..].find(';').ok_or(INVALID)? + 1;
    // FXC inlines the complete certificate and its exact fallback into a
    // single enormous program. Directly use the same exact reduction there.
    let store = if fxc {
        "rgba=select(rgba,vec4<f32>(rfChannel(point,axis,i)),vec4<bool>(i==0u,i==1u,i==2u,i==3u));"
    } else {
        "rgba[i]=exactFilterChannel(point,axis,i);"
    };
    source.replace_range(
        first..end,
        &format!(
            "var rgba=vec4<f32>(0);
 for(var i=0u;i<min(u32(u(63).z),4u);i++){{
  {store}
 }}
 return rgba;"
        ),
    );
    Ok(())
}

#[derive(Clone, Copy)]
pub(super) enum PaintTarget {
    Float,
    Byte,
    Planes,
}

impl NativeGpu {
    pub(super) fn paint_slot(&self, mode: usize, u: &[f32; 256]) -> usize {
        let key = if cfg!(windows) { slot(mode, u) } else { mode };
        #[cfg(windows)]
        let key = fxc_linear::key(key, u[28], self.description.shader_compiler.as_deref());
        key
    }

    pub(super) fn byte_paint_slot(&self, mode: usize, u: &mut [f32; 256]) -> usize {
        let key = self.paint_slot(mode, u);
        #[cfg(windows)]
        if matches!(key, LOCAL_BYTE_GLASS | CAPTURED_BYTE_GLASS)
            && self.description.shader_compiler.as_deref() == Some("fxc")
        {
            if !(0.0..=1.0).contains(&u[40]) {
                return mode;
            }
            prepare_glass_spectrum(u, key == CAPTURED_BYTE_GLASS);
        }
        key
    }

    pub(super) fn float_paint_slot(&self, mode: usize, u: &mut [f32; 256]) -> usize {
        let key = self.paint_slot(mode, u);
        if key == EXACT_ANALYTIC_GLASS && self.programs.glass_spectrum {
            if !(0.0..=1.0).contains(&u[40]) {
                return mode;
            }
            prepare_glass_spectrum(u, false);
        }
        key
    }

    pub(super) fn paint_stages(
        &self,
        target: PaintTarget,
        mode: usize,
        slot: usize,
    ) -> Result<(wgpu::ShaderModule, Option<wgpu::ShaderModule>), String> {
        let byte = !matches!(target, PaintTarget::Float);
        if !cfg!(windows) {
            return Ok((self.programs.full(&self.device, byte).clone(), None));
        }
        self.programs.sources.specialized_stages(
            &self.device,
            #[cfg(windows)]
            self.dx12_artifacts.as_ref(),
            target,
            mode,
            slot,
        )
    }
}

impl Sources {
    fn specialized_stages(
        &self,
        device: &wgpu::Device,
        #[cfg(windows)] artifacts: Option<&super::pso_cache::Dx12Artifacts>,
        target: PaintTarget,
        mode: usize,
        slot: usize,
    ) -> Result<(wgpu::ShaderModule, Option<wgpu::ShaderModule>), String> {
        let source = if matches!(target, PaintTarget::Float) {
            &self.float
        } else {
            &self.byte
        };
        let shader = specialize(source, mode, slot)?;
        #[cfg(windows)]
        let shader = if matches!(target, PaintTarget::Byte) {
            fxc_byte::backdrop(shader, mode, slot)?
        } else {
            shader
        };
        let shader = reachable::paint_source(&shader).unwrap_or(shader);
        #[cfg(windows)]
        let pixel = artifacts.and_then(|cache| {
            cache.fragment(device, &shader, mode, matches!(target, PaintTarget::Planes))
        });
        #[cfg(windows)]
        if pixel.is_some()
            && let Some(quad) = artifacts.and_then(|cache| cache.quad(device, &shader))
        {
            return Ok((quad, pixel));
        }
        #[cfg(not(windows))]
        let pixel = None;
        let module = device.create_shader_module(wgpu::ShaderModuleDescriptor {
            label: Some("Native compositor pass"),
            source: wgpu::ShaderSource::Wgsl(shader.into()),
        });
        Ok((module, pixel))
    }
}
