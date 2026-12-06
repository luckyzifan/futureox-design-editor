//! Specialize the shared compositor before the driver sees its control flow.
use naga::valid::{Capabilities, GlobalUse, ValidationFlags, Validator};
use naga::{
    Arena, BinaryOperator, Block, Constant, Expression, Handle, Literal, Module, Scalar, Span,
    Function, Statement, Type, TypeInner, UnaryOperator,
};
use std::{cmp::Ordering, collections::{BTreeMap, HashMap}};

const MODE_OVERRIDE: &str = "override COMPOSITOR_MODE:i32=-1;";
const MODE_EXPRESSION: &str = "let mode=select(i32(u(4).x),COMPOSITOR_MODE,COMPOSITOR_MODE>=0);";
const OVER_SIGNATURE: &str = "fn over(b:vec4<f32>,s:vec4<f32>,mode:i32)->vec4<f32>{";
const NORMAL_OVER_SIGNATURE: &str =
    "fn over(b:vec4<f32>,s:vec4<f32>,_blend:i32)->vec4<f32>{const mode:i32=0;";
const BACKGROUND_FRAGMENT: &str = "managedBackgroundFragment";
const SKETCH_GRADIENT_EXPRESSION: &str = "let sketch=kind==1&&u(49).w==-1.;";
const BILINEAR_CHANNELS: &str = "return vec4<f32>(bsBilinear(vec4<f32>(a.x,b.x,c.x,d.x),k.x,k.y,wordLimit,termCount),bsBilinear(vec4<f32>(a.y,b.y,c.y,d.y),k.x,k.y,wordLimit,termCount),bsBilinear(vec4<f32>(a.z,b.z,c.z,d.z),k.x,k.y,wordLimit,termCount),bsBilinear(vec4<f32>(a.w,b.w,c.w,d.w),k.x,k.y,wordLimit,termCount));";
const BILINEAR_LOOP: &str = r#"
    var result=vec4<f32>(0.0);
    for(var channel=0u;channel<4u;channel=channel+1u){
        result[channel]=bsBilinear(vec4<f32>(a[channel],b[channel],c[channel],d[channel]),k.x,k.y,wordLimit,termCount);
    }
    return result;"#;
const SKETCH_MOTION_SAMPLES: &str = r#"let near=addRN4(motionSample(p,u(10)),motionSample(p,u(11)));
 let far=addRN4(motionSample(p,u(12)),motionSample(p,u(13)));"#;
const SKETCH_MOTION_LOOP: &str = r#"
 var samples:array<vec4<f32>,4>;
 for(var tap=0u;tap<4u;tap=tap+1u){samples[tap]=motionSample(p,u(10u+tap));}
 let near=addRN4(samples[0],samples[1]);
 let far=addRN4(samples[2],samples[3]);"#;
const CORNER_SAMPLER: &str = r#"fn smp(tex:texture_2d<f32>,p:vec2<f32>,r:vec4<f32>)->vec4<f32>{
    let base=floor(p-r.xy-0.5)+r.xy+0.5;
    return bsCorner4(at(tex,base,r),at(tex,base+vec2<f32>(1,0),r),
        at(tex,base+vec2<f32>(0,1),r),at(tex,base+vec2<f32>(1,1),r));}"#;

#[derive(Clone, Copy, Default)]
pub(crate) struct VectorSpecialization {
    pub mode: usize,
    pub floating: bool,
    pub dx12: bool,
    pub paint_kind: Option<usize>,
    pub normal_blend: bool,
    pub integer_sampling: bool,
}

pub(crate) fn vector_shader(
    source: &str,
    settings: VectorSpecialization,
    fragment: &str,
) -> Result<String, String> {
    let mut module = vector_module(source, settings, fragment)?;
    if settings.dx12 {
        bind_f32_constants(&mut module);
    }
    emit_shader(&module)
}

/// Bake the managed WebGPU compositor shipped with the Windows desktop build.
/// Its bind-group writer supplies u(60).x = 1 for every draw. Specialize the
/// dispatch override while preserving all other per-draw uniforms.
pub fn bake_webgpu_compositor(
    source: &str,
    modes: &[u32],
    entries: &[String],
) -> Result<BTreeMap<String, String>, String> {
    let has_background = source.contains("@fragment fn managedBackgroundFragment(");
    if source.matches("const BYTE_SURFACE:bool=false;").count() != 1
        || source.matches(MODE_OVERRIDE).count() != 1
        || source.matches(MODE_EXPRESSION).count() != 1 + usize::from(has_background)
        || source.matches(BILINEAR_CHANNELS).count() != 1
        || source.matches(SKETCH_MOTION_SAMPLES).count() != 1
    {
        return Err("Unrecognized managed WebGPU compositor".into());
    }
    // Keep the original channel arithmetic in the original order. A single
    // loop body avoids four copies of the exact sampler in the HLSL compiler.
    let source = source
        .replace("u(60).x", "1.0f")
        .replace(BILINEAR_CHANNELS, BILINEAR_LOOP)
        .replace(SKETCH_MOTION_SAMPLES, SKETCH_MOTION_LOOP);
    let mut shaders = BTreeMap::new();
    for entry in entries {
        let module = compact_webgpu_shader(&source, entry)?;
        shaders.insert(entry.clone(), emit_shader(&module)?);
    }
    for &mode in modes {
        let variant = source
            .replacen(MODE_OVERRIDE, &format!("const COMPOSITOR_MODE:i32={mode};"), 1)
            .replace(MODE_EXPRESSION, "const mode=COMPOSITOR_MODE;");
        if mode == 12 && has_background {
            let mut module = compact_webgpu_shader(&variant, BACKGROUND_FRAGMENT)?;
            shaders.insert(format!("{BACKGROUND_FRAGMENT}:12"), emit_shader(&module)?);
            let fragment = module.entry_points.iter_mut().find(|entry| entry.name == BACKGROUND_FRAGMENT)
                .ok_or("Missing baked background entry")?;
            fragment.name = "fragment".into();
            shaders.insert("fragment:12".into(), emit_shader(&module)?);
            continue;
        }
        if mode == 67 {
            let blend = "i32(u(4).y)";
            if !variant.contains(blend) {
                return Err("Missing tint blend selector".into());
            }
            let normal_tint = variant.replace(blend, "0i");
            let module = compact_webgpu_shader(&normal_tint, "fragment")?;
            shaders.insert("fragment:67:0".into(), emit_shader(&module)?);
        }
        if mode == 2 {
            let paint_kind = "i32(u(7).x)";
            if !variant.contains(paint_kind) {
                return Err("Missing native paint kind".into());
            }
            // Indices match gpuPaintKinds in the managed uniform writer.
            for kind in 0..6 {
                let paint = variant.replace(paint_kind, &format!("{kind}i"));
                let module = compact_webgpu_shader(&paint, "fragment")?;
                shaders.insert(format!("fragment:2:{kind}"), emit_shader(&module)?);
                if kind == 1 {
                    if paint.matches(SKETCH_GRADIENT_EXPRESSION).count() != 1 {
                        return Err("Missing Sketch gradient selector".into());
                    }
                    for (name, sketch) in [("linear", false), ("sketch", true)] {
                        let source = paint.replace(SKETCH_GRADIENT_EXPRESSION, &format!("const sketch={sketch};"));
                        let module = compact_webgpu_shader(&source, "fragment")?;
                        shaders.insert(format!("fragment:2:1:{name}"), emit_shader(&module)?);
                    }
                }
            }
        }
        let module = compact_webgpu_shader(&variant, "fragment")?;
        shaders.insert(format!("fragment:{mode}"), emit_shader(&module)?);
    }
    Ok(shaders)
}

/// The analytic area programs (headers 0–2) cannot take the sampled branch.
/// Keep the original rectangle, interval and rounding code in the browser
/// shader, with its original pixel bounds test and storage-buffer layout.
pub fn bake_webgpu_analytic_area(source: &str) -> Result<String, String> {
    const SAMPLED_BRANCH: &str = "if(header.x==3.||header.x==4.||header.x==5.){";
    if source.matches(SAMPLED_BRANCH).count() != 1 {
        return Err("Unrecognized WebGPU area program selector".into());
    }
    let analytic = source.replacen(SAMPLED_BRANCH, "if(false){", 1);
    emit_shader(&compact_shader_entries(&analytic, "areaQuad", "areaFragment")?)
}

fn compact_webgpu_shader(source: &str, fragment: &str) -> Result<Module, String> {
    let mut module = compact_shader(source, fragment)?;
    let over = module.functions.iter().find_map(|(handle, function)| {
        (function.name.as_deref() == Some("over")).then_some(handle)
    });
    if let Some(over) = over {
        let normal_calls = module
            .functions
            .iter()
            .map(|(_, f)| f)
            .chain(module.entry_points.iter().map(|entry| &entry.function))
            .all(|f| only_normal_calls(&f.body, f, over));
        if normal_calls && source.matches(OVER_SIGNATURE).count() == 1 {
            // Every live call supplies literal blend mode 0. Remove unrelated
            // blend arithmetic before DXC duplicates it at each call site.
            let normal = source.replacen(OVER_SIGNATURE, NORMAL_OVER_SIGNATURE, 1);
            module = compact_shader(&normal, fragment)?;
        }
    }
    remove_unused_coverage_sample(&mut module)?;
    Ok(module)
}

fn remove_unused_coverage_sample(module: &mut Module) -> Result<(), String> {
    let Some(sampler) = module.functions.iter().find_map(|(handle, function)| {
        (function.name.as_deref() == Some("coverage_smp_A") &&
            function.arguments.iter().all(|arg| matches!(module.types[arg.ty].inner, TypeInner::Vector { .. })))
            .then_some(handle)
    }) else {
        return Ok(());
    };
    let info = Validator::new(ValidationFlags::all(), Capabilities::all())
        .validate(module)
        .map_err(|error| format!("Invalid specialized WebGPU compositor: {error}"))?;
    let effects = &info[sampler];
    if effects.may_kill || !effects.uniformity.requirements.is_empty() ||
        effects.global_uses.iter().any(|usage| usage.intersects(GlobalUse::WRITE | GlobalUse::ATOMIC))
    {
        return Ok(());
    }
    let mut removed = false;
    for (handle, function) in module.functions.iter_mut() {
        if !matches!(function.name.as_deref(), Some("shade" | "managedBackgroundShade")) {
            continue;
        }
        // The initial coverage read is shared by the original dispatcher.
        // Keep it only when the selected mode consumes its result.
        for index in (0..function.body.len()).rev() {
            let Statement::Call { function: called, result: Some(result), .. } = function.body[index]
            else {
                continue;
            };
            if called == sampler && info[handle][result].ref_count == 0 {
                function.named_expressions.shift_remove(&result);
                function.body.cull(index..=index);
                removed = true;
            }
        }
    }
    if removed {
        naga::compact::compact(module, naga::compact::KeepUnused::No);
    }
    Ok(())
}

fn only_normal_calls(block: &Block, scope: &Function, over: Handle<Function>) -> bool {
    block.iter().all(|statement| match statement {
        Statement::Call { function, arguments, .. } if *function == over => {
            matches!(
                arguments.get(2).map(|&arg| &scope.expressions[arg]),
                Some(Expression::Literal(Literal::I32(0)))
            )
        }
        Statement::Block(block) => only_normal_calls(block, scope, over),
        Statement::If { accept, reject, .. } => {
            only_normal_calls(accept, scope, over) && only_normal_calls(reject, scope, over)
        }
        Statement::Switch { cases, .. } => {
            cases.iter().all(|case| only_normal_calls(&case.body, scope, over))
        }
        Statement::Loop { body, continuing, .. } => {
            only_normal_calls(body, scope, over) && only_normal_calls(continuing, scope, over)
        }
        _ => true,
    })
}

fn emit_shader(module: &Module) -> Result<String, String> {
    let info = Validator::new(ValidationFlags::all(), Capabilities::all())
        .validate(module)
        .map_err(|error| format!("Invalid specialized compositor: {error}"))?;
    naga::back::wgsl::write_string(module, &info, naga::back::wgsl::WriterFlags::EXPLICIT_TYPES)
        .map_err(|error| format!("Could not emit specialized compositor: {error}"))
}

/// Naga 30 emits unsuffixed HLSL literals. DXC can promote their surrounding
/// arithmetic to double, which makes the resulting shader invalid on
/// GPUs without FP64. Named f32 constants survive the WGSL round trip
/// and give the HLSL operands an explicit type without changing their bits.
fn bind_f32_constants(module: &mut Module) {
    let ty = module.types.insert(
        Type {
            name: None,
            inner: TypeInner::Scalar(Scalar::F32),
        },
        Span::UNDEFINED,
    );
    let mut names = HashMap::new();
    let functions = module
        .functions
        .iter_mut()
        .map(|(_, function)| function)
        .chain(
            module
                .entry_points
                .iter_mut()
                .map(|entry| &mut entry.function),
        );
    for function in functions {
        for (_, expression) in function.expressions.iter_mut() {
            if let Expression::Literal(Literal::F32(value)) = *expression {
                let bits = value.to_bits();
                let constant = names.entry(bits).or_insert_with(|| {
                    let init = module
                        .global_expressions
                        .append(Expression::Literal(Literal::F32(value)), Span::UNDEFINED);
                    module.constants.append(
                        Constant {
                            name: Some(format!("dx12_f32_{bits:08x}")),
                            ty,
                            init,
                        },
                        Span::UNDEFINED,
                    )
                });
                *expression = Expression::Constant(*constant);
            }
        }
    }
}

fn vector_module(
    source: &str,
    settings: VectorSpecialization,
    fragment: &str,
) -> Result<Module, String> {
    if source.matches(MODE_OVERRIDE).count() != 1 || source.matches(MODE_EXPRESSION).count() != 1 {
        return Err("Unrecognized native compositor shader".into());
    }
    let mut source = source
        .replacen(
            MODE_OVERRIDE,
            &format!("const COMPOSITOR_MODE:i32={};", settings.mode),
            1,
        )
        .replacen(MODE_EXPRESSION, "const mode=COMPOSITOR_MODE;", 1)
        .replace("i32(u(4).x)", "COMPOSITOR_MODE")
        // The native frame sets this uniform from its floating surface flag
        // before every draw, including byte motion/zoom using VECTOR_SHADER.
        .replace("u(60).x", if settings.floating { "1.0f" } else { "0.0f" });
    // These values are invariant for this native draw and are part of its
    // pipeline cache key. All compositing and rounding expressions are shared.
    if let Some(kind) = settings.paint_kind {
        source = source.replace("i32(u(7).x)", &format!("{kind}i"));
    }
    if settings.normal_blend {
        if source.matches(OVER_SIGNATURE).count() != 1 {
            return Err("Unrecognized native blend shader".into());
        }
        // This variant only processes mode 3 with blend 0. Its call to
        // clippedBlend cannot change 0, so the shared over() has one live
        // blend mode. Fold it before DXC sees the other formulas.
        source = source.replace("u(4).y", "0.0f").replacen(
            OVER_SIGNATURE,
            NORMAL_OVER_SIGNATURE,
            1,
        );
    }
    if settings.integer_sampling {
        let start = source
            .find("fn smp(")
            .ok_or("Missing native vector sampler")?;
        let end = start
            + source[start..]
                .find("\nfn smpIndex(")
                .ok_or("Unrecognized native vector sampler")?;
        source.replace_range(start..end, CORNER_SAMPLER);
    }
    compact_shader(&source, fragment)
}

fn compact_shader(source: &str, fragment: &str) -> Result<Module, String> {
    compact_shader_entries(source, "quad", fragment)
}

fn compact_shader_entries(source: &str, vertex: &str, fragment: &str) -> Result<Module, String> {
    let mut module = naga::front::wgsl::parse_str(source)
        .map_err(|error| format!("Could not specialize compositor: {error}"))?;
    module
        .entry_points
        .retain(|entry| entry.name == vertex || entry.name == fragment);
    if module.entry_points.len() != 2 {
        return Err("Missing specialized compositor entries".into());
    }
    for (_, function) in module.functions.iter_mut() {
        let mut pruner = BranchPruner {
            expressions: &function.expressions,
            constants: &module.constants,
            globals: &module.global_expressions,
            changed: false,
        };
        pruner.prune(
            &mut function.body,
            &mut Facts {
                locals: vec![None; function.local_variables.len()],
                emitted: vec![None; function.expressions.len()],
            },
        );
        if pruner.changed {
            // The name table can retain call results from removed branches.
            function.named_expressions.clear();
        }
    }
    naga::compact::compact(&mut module, naga::compact::KeepUnused::No);
    Ok(module)
}

#[derive(Clone)]
struct Facts {
    locals: Vec<Option<bool>>,
    emitted: Vec<Option<bool>>,
}

struct BranchPruner<'a> {
    expressions: &'a Arena<Expression>,
    constants: &'a Arena<Constant>,
    globals: &'a Arena<Expression>,
    changed: bool,
}

impl BranchPruner<'_> {
    fn literal(&self, handle: Handle<Expression>) -> Option<Literal> {
        match self.expressions[handle] {
            Expression::Literal(value) => Some(value),
            Expression::Constant(constant) => match self.globals[self.constants[constant].init] {
                Expression::Literal(value) => Some(value),
                _ => None,
            },
            _ => None,
        }
    }

    fn value(&self, facts: &Facts, handle: Handle<Expression>) -> Option<bool> {
        match self.literal(handle) {
            Some(Literal::Bool(value)) => Some(value),
            _ => facts.emitted[handle.index()],
        }
    }

    fn emitted_value(&self, facts: &Facts, handle: Handle<Expression>) -> Option<bool> {
        match self.expressions[handle] {
            Expression::Load { pointer } => {
                self.local(pointer).and_then(|local| facts.locals[local])
            }
            Expression::Unary {
                op: UnaryOperator::LogicalNot,
                expr,
            } => self.value(facts, expr).map(|value| !value),
            Expression::Binary { op, left, right } => {
                let order = match (self.literal(left)?, self.literal(right)?) {
                    (Literal::Bool(left), Literal::Bool(right)) => left.cmp(&right),
                    (Literal::I32(left), Literal::I32(right)) => left.cmp(&right),
                    (Literal::U32(left), Literal::U32(right)) => left.cmp(&right),
                    (Literal::F32(left), Literal::F32(right)) => left.partial_cmp(&right)?,
                    _ => return None,
                };
                use BinaryOperator::*;
                Some(match op {
                    Equal => order == Ordering::Equal,
                    NotEqual => order != Ordering::Equal,
                    Less => order == Ordering::Less,
                    LessEqual => order != Ordering::Greater,
                    Greater => order == Ordering::Greater,
                    GreaterEqual => order != Ordering::Less,
                    _ => return None,
                })
            }
            _ => None,
        }
    }

    fn local(&self, pointer: Handle<Expression>) -> Option<usize> {
        match self.expressions[pointer] {
            Expression::LocalVariable(local) => Some(local.index()),
            _ => None,
        }
    }

    // True if every path leaves the block before the next statement.
    fn prune(&mut self, block: &mut Block, facts: &mut Facts) -> bool {
        for (index, statement) in block.iter_mut().enumerate() {
            let exits = match statement {
                Statement::Emit(range) => {
                    // A load sees the value when Naga emits it, even if a
                    // later statement stores a different value to the local.
                    for handle in range.clone() {
                        facts.emitted[handle.index()] = self.emitted_value(facts, handle);
                    }
                    false
                }
                Statement::Store { pointer, value } => {
                    if let Some(local) = self.local(*pointer) {
                        facts.locals[local] = self.value(facts, *value);
                    } else {
                        facts.locals.fill(None);
                    }
                    false
                }
                Statement::If {
                    condition,
                    accept,
                    reject,
                } => {
                    if let Some(value) = self.value(facts, *condition) {
                        let mut branch = std::mem::take(if value { accept } else { reject });
                        let exits = self.prune(&mut branch, facts);
                        *statement = Statement::Block(branch);
                        self.changed = true;
                        exits
                    } else {
                        let mut yes = facts.clone();
                        let mut no = facts.clone();
                        let accepts_exit = self.prune(accept, &mut yes);
                        let rejects_exit = self.prune(reject, &mut no);
                        // Naga lowers short-circuit conditions through a
                        // temporary. Keep its value only if both paths agree.
                        for ((local, yes), no) in
                            facts.locals.iter_mut().zip(yes.locals).zip(no.locals)
                        {
                            *local = if rejects_exit || yes == no {
                                yes
                            } else if accepts_exit {
                                no
                            } else {
                                None
                            };
                        }
                        accepts_exit && rejects_exit
                    }
                }
                Statement::Block(body) => self.prune(body, facts),
                Statement::Loop {
                    body, continuing, ..
                } => {
                    facts.locals.fill(None);
                    self.prune(body, &mut facts.clone());
                    self.prune(continuing, &mut facts.clone());
                    false
                }
                Statement::Switch { cases, .. } => {
                    facts.locals.fill(None);
                    for case in cases {
                        self.prune(&mut case.body, &mut facts.clone());
                    }
                    false
                }
                Statement::Return { .. }
                | Statement::Break
                | Statement::Continue
                | Statement::Kill => true,
                // Calls and writes through opaque pointers can change locals.
                _ => {
                    facts.locals.fill(None);
                    false
                }
            };
            if exits {
                if index + 1 < block.len() {
                    block.cull(index + 1..);
                    self.changed = true;
                }
                return true;
            }
        }
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use futureox_design_kernel::gpu::{BYTE_VECTOR_SHADER, VECTOR_SHADER};

    fn validate(module: &Module) {
        Validator::new(ValidationFlags::all(), Capabilities::all())
            .validate(module)
            .unwrap();
    }

    #[test]
    fn webgpu_area_specialization_keeps_exact_analytic_coverage() {
        let source = futureox_design_kernel::gpu::area_shader();
        let baked = bake_webgpu_analytic_area(&source).unwrap();
        let module = naga::front::wgsl::parse_str(&baked).unwrap();
        validate(&module);
        let functions: Vec<_> = module
            .functions
            .iter()
            .filter_map(|(_, function)| function.name.as_deref())
            .collect();
        assert!(functions.contains(&"areaCoverage"));
        assert!(functions.contains(&"cvAxis"));
        assert!(!functions.contains(&"sampleCoverage"));
        assert!(bake_webgpu_analytic_area(&source.replace("header.x==5.", "header.x==6.")).is_err());
    }

    #[test]
    fn background_compiles_without_unrelated_effects() {
        let settings = VectorSpecialization {
            mode: 12,
            ..Default::default()
        };
        let module = vector_module(BYTE_VECTOR_SHADER, settings, "fragmentPlanes").unwrap();
        validate(&module);
        assert!(!module.functions.iter().any(|(_, function)| {
            matches!(
                function.name.as_deref(),
                Some("motionBlurPixel" | "curveMask" | "textureReplayEffect" | "linearImage")
            )
        }));
    }

    #[test]
    fn chosen_modes_keep_valid_texture_and_float_paths() {
        for (source, mode, floating) in [
            (BYTE_VECTOR_SHADER, 2, false),
            (VECTOR_SHADER, 25, true),
            (VECTOR_SHADER, 61, false),
            (VECTOR_SHADER, 61, true),
        ] {
            let settings = VectorSpecialization {
                mode,
                floating,
                ..Default::default()
            };
            validate(&vector_module(source, settings, "fragment").unwrap());
        }
    }

    #[test]
    fn solid_paint_does_not_compile_gradient_or_image_code() {
        let settings = VectorSpecialization {
            mode: 2,
            paint_kind: Some(0),
            ..Default::default()
        };
        let module = vector_module(BYTE_VECTOR_SHADER, settings, "fragment").unwrap();
        validate(&module);
        assert!(!module.functions.iter().any(|(_, function)| matches!(
            function.name.as_deref(),
            Some("sketchGradientPaint" | "linearGradient" | "halfScaleStretch")
        )));
    }

    #[test]
    fn baked_linear_paints_compile_only_the_selected_gradient_family() {
        let baked = super::bake_webgpu_compositor(VECTOR_SHADER, &[2], &[]).unwrap();
        for (variant, retained, removed) in [
            ("linear", "linearGradient", "sketchGradientPaint"),
            ("sketch", "sketchGradientPaint", "linearGradient"),
        ] {
            let source = &baked[&format!("fragment:2:1:{variant}")];
            let module = naga::front::wgsl::parse_str(source).unwrap();
            validate(&module);
            assert!(module.functions.iter().any(|(_, f)| f.name.as_deref() == Some(retained)));
            assert!(!module.functions.iter().any(|(_, f)| f.name.as_deref() == Some(removed)));
        }
    }

    #[test]
    fn integer_sampler_keeps_the_exact_corner_and_drops_general_sampling() {
        let settings = VectorSpecialization {
            mode: 3,
            floating: true,
            integer_sampling: true,
            ..Default::default()
        };
        let module = vector_module(VECTOR_SHADER, settings, "fragment").unwrap();
        validate(&module);
        assert!(
            module
                .functions
                .iter()
                .any(|(_, function)| function.name.as_deref() == Some("bsCorner4"))
        );
        assert!(
            !module
                .functions
                .iter()
                .any(|(_, function)| function.name.as_deref() == Some("bsBilinear4"))
        );
    }

    #[test]
    fn normal_blend_keeps_the_rounding_and_omits_other_blend_functions() {
        let settings = VectorSpecialization {
            mode: 3,
            floating: true,
            normal_blend: true,
            ..Default::default()
        };
        let module = vector_module(VECTOR_SHADER, settings, "fragment").unwrap();
        validate(&module);
        assert!(
            module
                .functions
                .iter()
                .any(|(_, function)| function.name.as_deref() == Some("addRN4"))
        );
        assert!(!module.functions.iter().any(|(_, function)| matches!(
            function.name.as_deref(),
            Some("blendRN" | "channelRN" | "sketchGradientOver")
        )));
    }

    #[test]
    fn webgpu_specialization_preserves_observable_calls() {
        let source = r#"
var<private> touched: u32;
fn coverage_smp_A(p:vec2<f32>,r:vec4<f32>)->vec4<f32>{return r+vec4<f32>(p,0.,0.);}
fn otherBlend(b:vec4<f32>,s:vec4<f32>)->vec4<f32>{return b+s;}
fn over(b:vec4<f32>,s:vec4<f32>,mode:i32)->vec4<f32>{if(mode==0){return b;}return otherBlend(b,s);}
fn shade(p:vec2<f32>)->vec4<f32>{
 let unused=coverage_smp_A(p,vec4<f32>(0.));return over(vec4<f32>(p,0.,0.),vec4<f32>(1.),0);}
@vertex fn quad()->@builtin(position) vec4<f32>{return vec4<f32>(0.);}
@fragment fn fragment(@builtin(position) p:vec4<f32>)->@location(0) vec4<f32>{return shade(p.xy);}
"#;
        let bake = |source| emit_shader(&compact_webgpu_shader(source, "fragment").unwrap()).unwrap();
        let normal = bake(source);
        assert!(!normal.contains("fn coverage_smp_A"));
        assert!(!normal.contains("fn otherBlend"));

        let dynamic = source.replace("vec4<f32>(1.),0);", "vec4<f32>(1.),i32(p.x));");
        assert!(bake(&dynamic).contains("fn otherBlend"));
        let side_effect = source.replace("{return r+", "{touched=42u;return r+");
        assert!(bake(&side_effect).contains("fn coverage_smp_A"));
        let live = source.replace("over(vec4<f32>(p,0.,0.),", "over(unused,");
        assert!(bake(&live).contains("fn coverage_smp_A"));
    }

    #[cfg(windows)]
    #[test]
    fn dx12_f32_operands_stay_typed_after_the_wgsl_round_trip() {
        use naga::back::hlsl;
        let mut module = naga::front::wgsl::parse_str(
            "@fragment fn test(@builtin(position) p: vec4f) -> @location(0) vec4f {
                return vec4f(max(p.x, 0.0) * 0.5, 0.0, 0.0, 1.0);
            }",
        )
        .unwrap();
        bind_f32_constants(&mut module);
        let module = naga::front::wgsl::parse_str(&emit_shader(&module).unwrap()).unwrap();
        let info = Validator::new(ValidationFlags::all(), Capabilities::all())
            .validate(&module)
            .unwrap();
        let mut text = String::new();
        hlsl::Writer::new(
            &mut text,
            &hlsl::Options::default(),
            &hlsl::PipelineOptions::default(),
        )
        .write(&module, &info, None)
        .unwrap();
        assert!(text.contains("static const float dx12_f32_3f000000"));
        assert!(text.contains("* dx12_f32_3f000000"));
    }
}
