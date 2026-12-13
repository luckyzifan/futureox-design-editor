//! Shared WGSL shader catalog for the CPU/GPU vector pipeline.
//! Byte-exact program sources; the kernel and the native wgpu compositor
//! compose the same words.

/// Native wgpu composition of the shared vector shader. Heavy private-array
/// programs (`coverage64`, `rational-filter`, and instanced `solid-batch`)
/// live in dedicated modules so ordinary compositor passes never carry them.
pub const VECTOR_SHADER: &str = concat!(
    "const BYTE_SURFACE:bool=false;\n",
    include_str!("../shaders/sampling.wgsl"),
    "\nfn rationalBlur(point:vec2<f32>,axis:vec2<f32>)->vec4<f32>{return vec4<f32>(0);}\n",
    include_str!("../shaders/vector.wgsl"),
);
pub const BYTE_VECTOR_SHADER: &str = concat!(
    "const BYTE_SURFACE:bool=true;\n",
    include_str!("../shaders/byte-sampling.wgsl"),
    "\nfn rationalBlur(point:vec2<f32>,axis:vec2<f32>)->vec4<f32>{return vec4<f32>(0);}\n",
    include_str!("../shaders/vector.wgsl"),
);
pub const SOLID_BATCH_SHADER: &str = concat!(
    include_str!("../shaders/sample-coverage.wgsl"),
    "\n",
    include_str!("../shaders/solid-batch.wgsl"),
);
pub fn exact_filter_shader() -> String {
    let sampling = include_str!("../shaders/sampling.wgsl");
    let sampling_header = sampling
        .split("fn bsParts")
        .next()
        .expect("static sampling marker");
    format!(
        "{}\n{}\n{}\n{}\n{}",
        r#"struct Params { values:array<vec4<f32>,64> }
@group(0) @binding(0) var<uniform> params:Params;
@group(0) @binding(1) var sourceA:texture_2d<f32>;
@group(0) @binding(2) var sourceB:texture_2d<f32>;
@group(0) @binding(3) var sourceC:texture_2d<f32>;
fn u(i:u32)->vec4<f32>{return params.values[i];}"#,
        sampling_header,
        include_str!("../shaders/rational-filter.wgsl"),
        include_str!("../shaders/certified-rational.wgsl"),
        r#"fn exactFilterChannel(point:vec2<f32>,axis:vec2<f32>,channel:u32)->f32{
 let certified=rfCertifiedChannel(point,axis,channel);
 if(certified.y!=0u){return bitcast<f32>(certified.x);}
 return rfChannel(point,axis,channel);
}
@vertex fn quad(@builtin(vertex_index) i:u32)->@builtin(position) vec4<f32>{let x=f32((i<<1u)&2u);let y=f32(i&2u);return vec4<f32>(x*2.-1.,1.-y*2.,0.,1.);}
@fragment fn fragment(@builtin(position) p:vec4<f32>)->@location(0) vec4<f32>{
 let point=p.xy+u(0).xy;
 let axis=select(vec2<f32>(0,1),vec2<f32>(1,0),u(9).y<0.5);
 return vec4<f32>(exactFilterChannel(point,axis,0u),exactFilterChannel(point,axis,1u),exactFilterChannel(point,axis,2u),exactFilterChannel(point,axis,3u));
}"#
    )
}
pub fn area_shader() -> String {
    let source = include_str!("../shaders/vector.wgsl");
    let first = source.find("fn fixedLinear").expect("static shader marker");
    let start = source
        .find("fn scaledPositive64")
        .expect("static shader marker");
    let end = source.find("fn paintUV").expect("static shader marker");
    format!(
        "{}\n{}\n{}\n{}\n{}\n{}",
        &source[..first],
        &source[start..end],
        include_str!("../shaders/coverage64.wgsl"),
        include_str!("../shaders/sample-coverage.wgsl"),
        include_str!("../shaders/area.wgsl"),
        r#"
struct AreaParams { values:array<vec4<f32>,64> }
@group(0) @binding(0) var<uniform> params:AreaParams;
@group(0) @binding(4) var<storage,read> curves:array<vec4<f32>>;
fn cvFetch(index:u32)->vec4<f32>{return curves[u32(params.values[9].x)+index];}
fn cvSampleIndex()->i32{return i32(params.values[9].z);}
@vertex fn areaQuad(@builtin(vertex_index) i:u32)->@builtin(position) vec4<f32>{let x=f32((i<<1u)&2u);let y=f32(i&2u);return vec4<f32>(x*2.-1.,1.-y*2.,0.,1.);}
@fragment fn areaFragment(@builtin(position) p:vec4<f32>)->@location(0) vec4<f32>{return vec4<f32>(areaCoverage(vec2<i32>(floor(p.xy))));}
"#
    )
}

/// Deterministic gradient-noise table shared with the Sketch gradient pass.
pub const SKETCH_GRADIENT_NOISE: &str = include_str!("../shaders/sketch-gradient-noise.json");
