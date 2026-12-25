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
        include_str!("../shaders/exact-filter-head.wgsl"),
        sampling_header,
        include_str!("../shaders/rational-filter.wgsl"),
        include_str!("../shaders/certified-rational.wgsl"),
        include_str!("../shaders/exact-filter-tail.wgsl")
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
        include_str!("../shaders/area-tail.wgsl")
    )
}

/// Deterministic gradient-noise table shared with the Sketch gradient pass.
pub const SKETCH_GRADIENT_NOISE: &str = include_str!("../shaders/sketch-gradient-noise.json");

/// Opt-in GPU-driven interactive compute shaders (Phase 3A dual-lane):
/// hierarchical transform propagation, 16x16 screen-space tile binning, and
/// analytical quadratic Bezier (Slug) glyph/vector tile shading.
pub const COMPUTE_TRANSFORM_PROPAGATE_SHADER: &str =
    include_str!("../shaders/compute-transform-propagate.wgsl");
pub const COMPUTE_TILE_BINNING_SHADER: &str = include_str!("../shaders/compute-tile-binning.wgsl");
pub const COMPUTE_GLYPH_SLUG_SHADER: &str = include_str!("../shaders/compute-glyph-slug.wgsl");
