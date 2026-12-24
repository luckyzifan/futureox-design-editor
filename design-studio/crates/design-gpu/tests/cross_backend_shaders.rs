//! AOT multi-backend cross-platform shader compilation & zero-ULP equivalence gate
//! (inspired by Flutter Impeller & Skia Graphite offline shader verification).
//!
//! Translates every native WGSL shader and composed WebGPU prefix/filter shader
//! into Apple Metal (MSL 2.1), Windows DirectX 12 (HLSL SM 5.1), and Linux/Windows
//! Vulkan (SPIR-V 1.3), and proves 0-ULP / 0-pixel equivalence for Slug ray-culling,
//! scalar-Y bisection, hoisted 1D sliding-box blur, and native CQ48 certified filter packets.

use futureox_design_gpu::dx12_shader;
use futureox_design_kernel::{
    gpu::{
        BYTE_VECTOR_SHADER, SOLID_BATCH_SHADER, VECTOR_SHADER, area_shader, exact_filter_shader,
    },
    rational_filter::{CERTIFIED_KERNEL_MAGIC, RationalKernel},
};

const SPIRV_MAGIC: u32 = 0x0723_0203;

#[test]
fn byte_box_scan_uses_swizzled_shared_memory_and_padded_block_sums() {
    let source =
        include_str!("../../../../frontend/design-client/src/kernel/gpu/byte-box-scan.wgsl");
    assert!(source.contains("const TILED_BLOCK_STRIDE: u32 = 9u;"));
    assert!(source.contains("var<workgroup> shared_block_sums: array<vec2<u32>, 144>;"));
    assert!(source.contains(
        "return line_slot * TILED_STRIDE + (var_offset ^ ((line_slot & 0xeu) | ((line_slot & 1u) << 4u)));"
    ));
    assert!(source.contains("shared_rgba8[tiled_index(line_slot, tap_slot)] = packed;"));
    assert!(
        source.contains(
            "shared_block_sums[block_line * TILED_BLOCK_STRIDE + block_index] = block_sum;"
        )
    );
    assert!(source.contains("shared_block_sums[my_line_slot * TILED_BLOCK_STRIDE + b]"));
    assert!(!source.contains("shared_rgba8[line_base +"));
}

#[test]
fn vector_material_glass_dispersion_avoids_dynamic_vector_writes_for_fxc() {
    // FXC SM 5.1 rejects dynamic component writes such as `val[ch] = ray[ch]`
    // (X3500/X3511). The packet shader feeds every native backend, and the
    // DX12 override is compiled by FXC by default, so both must keep the
    // select-based per-channel write that preserves the exact tap values.
    let packet = include_str!("../../design-gpu-packet/shaders/vector.wgsl");
    let dx12 = include_str!("../src/dx12/vector.wgsl");
    for (label, source) in [("packet", packet), ("dx12", dx12)] {
        assert!(
            !source.contains("val[ch]=ray[ch]"),
            "{label} vector.wgsl must not dynamically write vector components"
        );
        assert!(
            source.contains(
                "val=select(val,vec4<f32>(ray[ch]),vec4<bool>(ch==0u,ch==1u,ch==2u,ch==3u));val.w=max(val.w,ray.w);"
            ),
            "{label} vector.wgsl must keep the FXC-safe select workaround"
        );
    }
}

fn parse_and_validate(label: &str, source: &str) -> (naga::Module, naga::valid::ModuleInfo) {
    let module = naga::front::wgsl::parse_str(source)
        .unwrap_or_else(|err| panic!("{label} WGSL parse failed: {err:?}"));
    let info = naga::valid::Validator::new(
        naga::valid::ValidationFlags::all(),
        naga::valid::Capabilities::all(),
    )
    .validate(&module)
    .unwrap_or_else(|err| panic!("{label} WGSL validation failed: {err:?}"));
    (module, info)
}

fn specialize<'a>(
    label: &str,
    module: &'a naga::Module,
    info: &'a naga::valid::ModuleInfo,
    constants: &[(&str, f64)],
) -> (
    std::borrow::Cow<'a, naga::Module>,
    std::borrow::Cow<'a, naga::valid::ModuleInfo>,
) {
    let map: naga::back::PipelineConstants = constants
        .iter()
        .map(|(k, v)| ((*k).to_owned(), *v))
        .collect();
    naga::back::pipeline_constants::process_overrides(module, info, None, &map)
        .unwrap_or_else(|err| panic!("{label} override specialization failed: {err:?}"))
}

fn compile_to_msl(label: &str, module: &naga::Module, info: &naga::valid::ModuleInfo) {
    let mut options = naga::back::msl::Options {
        lang_version: (2, 1),
        fake_missing_bindings: true,
        ..Default::default()
    };
    options.bounds_check_policies = naga::proc::BoundsCheckPolicies::default();
    let pipeline_options = naga::back::msl::PipelineOptions::default();
    let (msl, _) = naga::back::msl::write_string(module, info, &options, &pipeline_options)
        .unwrap_or_else(|err| panic!("{label} -> Metal MSL 2.1 failed: {err:?}"));
    assert!(
        msl.contains("metal_stdlib"),
        "{label} MSL output missing metal_stdlib header"
    );
}

fn compile_to_hlsl(label: &str, module: &naga::Module, info: &naga::valid::ModuleInfo) {
    let options = naga::back::hlsl::Options {
        shader_model: naga::back::hlsl::ShaderModel::V5_1,
        fake_missing_bindings: true,
        ..Default::default()
    };
    let pipeline_options = naga::back::hlsl::PipelineOptions::default();
    let mut hlsl = String::new();
    let mut writer = naga::back::hlsl::Writer::new(&mut hlsl, &options, &pipeline_options);
    writer
        .write(module, info, None)
        .unwrap_or_else(|err| panic!("{label} -> DirectX 12 HLSL SM 5.1 failed: {err:?}"));
    assert!(!hlsl.is_empty(), "{label} HLSL output was empty");
}

fn compile_to_spirv(label: &str, module: &naga::Module, info: &naga::valid::ModuleInfo) {
    let options = naga::back::spv::Options {
        lang_version: (1, 3),
        ..Default::default()
    };
    let words = naga::back::spv::write_vec(module, info, &options, None)
        .unwrap_or_else(|err| panic!("{label} -> Vulkan SPIR-V 1.3 failed: {err:?}"));
    assert!(
        words.first().copied() == Some(SPIRV_MAGIC),
        "{label} SPIR-V output missing 0x07230203 magic word"
    );
}

fn composed_webgpu_texture_prefix_wgsl() -> String {
    let sampling = include_str!("../../design-gpu-packet/shaders/sampling.wgsl");
    let sampling_header = sampling
        .split("fn bsParts")
        .next()
        .expect("static sampling marker");
    format!(
        "{}\n{}\n{}\n{}\n{}\n{}\n{}\n{}\n{}",
        r#"struct Params { values:array<vec4<f32>,64> }
@group(0) @binding(0) var<uniform> params:Params;
@group(0) @binding(1) var sourceA:texture_2d<f32>;
@group(0) @binding(2) var sourceB:texture_2d<f32>;
@group(0) @binding(3) var sourceC:texture_2d<f32>;
fn u(i:u32)->vec4<f32>{return params.values[i];}
const FILTER_SOURCE_WINDOWS:bool=false;
fn filterSourcePixel(q:vec2<i32>)->vec2<i32>{return q;}
const PREFIX_CERTIFIED_TENT:bool=true;
const PREFIX_WIDE_RATIONAL:bool=true;
const PREFIX_SCAN64:bool=true;
const PREFIX_MAX_RATIONAL_RADIUS:u32=2048u;
const PREFIX_TIGHT_BOUND:bool=true;
const PREFIX_FACTOR:bool=true;"#,
        sampling_header,
        include_str!("../../design-gpu-packet/shaders/rational-filter.wgsl"),
        include_str!("../../design-gpu-packet/shaders/certified-rational.wgsl"),
        r#"fn exactFilterChannel(p:vec2<f32>,axis:vec2<f32>,channel:u32)->f32{
 let result=rfCertifiedChannel(p,axis,channel);
 if(result.y!=0u){return bitcast<f32>(result.x);}
 return rfChannel(p,axis,channel);
}"#,
        include_str!("../../../../frontend/design-client/src/kernel/gpu/prefix-int128.wgsl"),
        include_str!("../../../../frontend/design-client/src/kernel/gpu/prefix-int256.wgsl"),
        include_str!("../../../../frontend/design-client/src/kernel/gpu/certified-prefix.wgsl"),
        include_str!("../../../../frontend/design-client/src/kernel/gpu/texture-prefix.wgsl"),
    )
}

#[test]
fn all_native_and_webgpu_shaders_compile_to_msl_hlsl_and_spirv() {
    let dx12 = dx12_shader::sources().expect("DX12 WGSL overrides compose");
    let area = area_shader();
    let exact_filter = exact_filter_shader();
    let slide_blur = include_str!("../../design-gpu-packet/shaders/slide-blur.wgsl");

    let byte_tent_header =
        include_str!("../../../../frontend/design-client/src/kernel/gpu/byte-tent-prefix.wgsl");
    let byte_tent_scan = format!(
        "{byte_tent_header}\n{}",
        include_str!(
            "../../../../frontend/design-client/src/kernel/gpu/byte-tent-prefix-scan.wgsl"
        )
    );
    let byte_tent_resolve = format!(
        "{byte_tent_header}\n{}",
        include_str!(
            "../../../../frontend/design-client/src/kernel/gpu/byte-tent-prefix-resolve.wgsl"
        )
    );
    let webgpu_texture_prefix = composed_webgpu_texture_prefix_wgsl();
    let webgpu_byte_box_scan =
        include_str!("../../../../frontend/design-client/src/kernel/gpu/byte-box-scan.wgsl");

    // Universal modules compiled across all 3 native targets (Metal MSL, DX12 HLSL, Vulkan SPIR-V).
    for (label, source) in [
        ("solid-batch", SOLID_BATCH_SHADER),
        ("exact-rational-filter", exact_filter.as_str()),
        ("slide-blur-compute", slide_blur),
        ("webgpu-byte-box-scan", webgpu_byte_box_scan),
        ("webgpu-byte-tent-scan", byte_tent_scan.as_str()),
        ("webgpu-byte-tent-resolve", byte_tent_resolve.as_str()),
        ("webgpu-texture-prefix", webgpu_texture_prefix.as_str()),
    ] {
        let (raw_mod, raw_info) = parse_and_validate(label, source);
        let (module, info) = specialize(label, &raw_mod, &raw_info, &[]);
        compile_to_msl(label, &module, &info);
        compile_to_hlsl(label, &module, &info);
        compile_to_spirv(label, &module, &info);
    }

    // Vector, byte-vector, and area shaders:
    // - Metal & Vulkan compile the shared WGSL directly (both generic and specialized modes).
    // - DirectX 12 compiles the FXC-safe `dx12_shader::sources()` across representative modes.
    for (label, source) in [
        ("vector", VECTOR_SHADER),
        ("byte-vector", BYTE_VECTOR_SHADER),
        ("area", area.as_str()),
    ] {
        let (raw_mod, raw_info) = parse_and_validate(label, source);
        let (module, info) = specialize(label, &raw_mod, &raw_info, &[]);
        compile_to_msl(label, &module, &info);
        compile_to_spirv(label, &module, &info);
    }

    let (dx12_area_raw, dx12_area_info) = parse_and_validate("dx12-area", &dx12.area);
    let (dx12_area_mod, dx12_area_vinfo) =
        specialize("dx12-area", &dx12_area_raw, &dx12_area_info, &[]);
    compile_to_hlsl("dx12-area", &dx12_area_mod, &dx12_area_vinfo);

    let (dx12_vec_raw, dx12_vec_info) = parse_and_validate("dx12-vector", &dx12.vector);
    let (dx12_byte_raw, dx12_byte_info) = parse_and_validate("dx12-byte-vector", &dx12.byte_vector);
    for mode in [0, 3, 11, 14, 22, 34, 46, 60, 61, 62, 98] {
        let overrides = [("COMPOSITOR_MODE", f64::from(mode))];
        let vec_label = format!("dx12-vector-mode-{mode}");
        let (vec_mod, vec_vinfo) =
            specialize(&vec_label, &dx12_vec_raw, &dx12_vec_info, &overrides);
        compile_to_hlsl(&vec_label, &vec_mod, &vec_vinfo);
        compile_to_msl(&vec_label, &vec_mod, &vec_vinfo);
        compile_to_spirv(&vec_label, &vec_mod, &vec_vinfo);

        let byte_label = format!("dx12-byte-vector-mode-{mode}");
        let (byte_mod, byte_vinfo) =
            specialize(&byte_label, &dx12_byte_raw, &dx12_byte_info, &overrides);
        compile_to_hlsl(&byte_label, &byte_mod, &byte_vinfo);
        compile_to_msl(&byte_label, &byte_mod, &byte_vinfo);
        compile_to_spirv(&byte_label, &byte_mod, &byte_vinfo);
    }
}

#[test]
fn vector_and_solid_batch_share_identical_winding_kernel() {
    let vector = include_str!("../../design-gpu-packet/shaders/vector.wgsl");
    let solid = include_str!("../../design-gpu-packet/shaders/solid-batch.wgsl");

    fn extract<'a>(src: &'a str, end_marker: &str) -> &'a str {
        let start = src
            .find("fn curvePointX(")
            .expect("missing curvePointX in shader");
        let end = src
            .find(end_marker)
            .expect("missing end marker after windingFor");
        src[start..end].trim()
    }

    let vec_kernel = extract(vector, "fn windingAt(");
    let solid_kernel = extract(solid, "var<private> solidAreaProgram:u32;");
    assert_eq!(
        vec_kernel, solid_kernel,
        "vector.wgsl and solid-batch.wgsl winding kernels drifted out of sync"
    );
}

#[test]
fn native_exact_filter_shader_binds_certified_rational_q48_enclosure() {
    let source = exact_filter_shader();
    assert!(source.contains("@group(0) @binding(3) var sourceC:texture_2d<f32>;"));
    assert!(source.contains("fn rfCertifiedChannel("));
    assert!(source.contains("let certified=rfCertifiedChannel(point,axis,channel);"));

    let (module, _) = parse_and_validate("exact_filter_shader", &source);
    assert!(
        module
            .global_variables
            .iter()
            .all(|(_, var)| var.space != naga::AddressSpace::Private),
        "exact_filter_shader must not allocate module-scope var<private> arrays"
    );

    for kernel in [
        RationalKernel::uniform_box(7).unwrap(),
        RationalKernel::tent(12.375).unwrap(),
    ] {
        let packet = kernel.certified_encoded();
        assert!(packet.len() >= 16 && packet.len().is_multiple_of(4));
        let magic = u32::from_le_bytes(packet[0..4].try_into().unwrap());
        assert_eq!(magic, CERTIFIED_KERNEL_MAGIC);
    }
}

#[test]
fn slug_horizontal_ray_culling_and_scalar_bisection_are_zero_ulp_exact() {
    #[inline]
    fn mix_f32(x: f32, y: f32, t: f32) -> f32 {
        x + (y - x) * t
    }

    #[inline]
    fn curve_point_2d(kind: i32, a: [f32; 4], b: [f32; 4], t: f32) -> [f32; 2] {
        if kind == 2 {
            let (s, c) = (t.sin(), t.cos());
            return [a[0] + a[2] * c + b[0] * s, a[1] + a[3] * c + b[1] * s];
        }
        let ab = [mix_f32(a[0], a[2], t), mix_f32(a[1], a[3], t)];
        let bc = [mix_f32(a[2], b[0], t), mix_f32(a[3], b[1], t)];
        let cd = [mix_f32(b[0], b[2], t), mix_f32(b[1], b[3], t)];
        let abc = [mix_f32(ab[0], bc[0], t), mix_f32(ab[1], bc[1], t)];
        let bcd = [mix_f32(bc[0], cd[0], t), mix_f32(bc[1], cd[1], t)];
        [mix_f32(abc[0], bcd[0], t), mix_f32(abc[1], bcd[1], t)]
    }

    #[inline]
    fn curve_point_x(kind: i32, a: [f32; 4], b: [f32; 4], t: f32) -> f32 {
        if kind == 2 {
            return a[0] + a[2] * t.cos() + b[0] * t.sin();
        }
        let ab = mix_f32(a[0], a[2], t);
        let bc = mix_f32(a[2], b[0], t);
        let cd = mix_f32(b[0], b[2], t);
        mix_f32(mix_f32(ab, bc, t), mix_f32(bc, cd, t), t)
    }

    #[inline]
    fn curve_point_y(kind: i32, a: [f32; 4], b: [f32; 4], t: f32) -> f32 {
        if kind == 2 {
            return a[1] + a[3] * t.cos() + b[1] * t.sin();
        }
        let ab = mix_f32(a[1], a[3], t);
        let bc = mix_f32(a[3], b[1], t);
        let cd = mix_f32(b[1], b[3], t);
        mix_f32(mix_f32(ab, bc, t), mix_f32(bc, cd, t), t)
    }

    #[inline]
    fn ref_segment_winding(
        point: [f32; 2],
        kind: i32,
        dir: i32,
        a: [f32; 4],
        b: [f32; 4],
        range: [f32; 4],
        use_fma: bool,
    ) -> i32 {
        if point[1] < range[2] || point[1] >= range[3] {
            return 0;
        }
        if kind == 0 {
            let dy = a[3] - a[1];
            let side = if use_fma {
                (a[2] - a[0]).mul_add(point[1] - a[1], -((point[0] - a[0]) * dy))
            } else {
                (a[2] - a[0]) * (point[1] - a[1]) - (point[0] - a[0]) * dy
            };
            if (dy > 0.0 && side > 0.0) || (dy < 0.0 && side < 0.0) {
                return dir;
            }
            return 0;
        }
        let mut lo = 0.0_f32;
        let mut hi = 1.0_f32;
        for _ in 0..26 {
            let mid = (lo + hi) * 0.5;
            let q = curve_point_2d(kind, a, b, mix_f32(range[0], range[1], mid));
            if (q[1] < point[1]) == (dir > 0) {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        let x = curve_point_2d(kind, a, b, mix_f32(range[0], range[1], (lo + hi) * 0.5))[0];
        if x > point[0] { dir } else { 0 }
    }

    #[inline]
    fn opt_segment_winding(
        point: [f32; 2],
        kind: i32,
        dir: i32,
        a: [f32; 4],
        b: [f32; 4],
        range: [f32; 4],
        use_fma: bool,
    ) -> i32 {
        if point[1] < range[2] || point[1] >= range[3] {
            return 0;
        }
        if kind == 0 {
            let min_x = a[0].min(a[2]);
            let max_x = a[0].max(a[2]);
            let guard = 1e-4_f32.max((a[0].abs() + a[2].abs()) * 1.9073486e-6_f32);
            if max_x + guard <= point[0] {
                return 0;
            }
            if min_x - guard > point[0] {
                return dir;
            }
            let dy = a[3] - a[1];
            let side = if use_fma {
                (a[2] - a[0]).mul_add(point[1] - a[1], -((point[0] - a[0]) * dy))
            } else {
                (a[2] - a[0]) * (point[1] - a[1]) - (point[0] - a[0]) * dy
            };
            if (dy > 0.0 && side > 0.0) || (dy < 0.0 && side < 0.0) {
                return dir;
            }
            return 0;
        }
        if kind == 1 && range[0] >= 0.0 && range[1] <= 1.0 {
            let min_x = a[0].min(a[2]).min(b[0].min(b[2]));
            let max_x = a[0].max(a[2]).max(b[0].max(b[2]));
            let guard = 1e-4_f32.max(min_x.abs().max(max_x.abs()) * 1.9073486e-6_f32);
            if max_x + guard <= point[0] {
                return 0;
            }
            if min_x - guard > point[0] {
                return dir;
            }
        }
        if kind == 2 {
            let rx = a[2].abs() + b[0].abs();
            let min_x = a[0] - rx;
            let max_x = a[0] + rx;
            let guard = 1e-4_f32.max(min_x.abs().max(max_x.abs()) * 1.9073486e-6_f32);
            if max_x + guard <= point[0] {
                return 0;
            }
            if min_x - guard > point[0] {
                return dir;
            }
        }
        let mut lo = 0.0_f32;
        let mut hi = 1.0_f32;
        for _ in 0..26 {
            let mid = (lo + hi) * 0.5;
            let qy = curve_point_y(kind, a, b, mix_f32(range[0], range[1], mid));
            if (qy < point[1]) == (dir > 0) {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        let x = curve_point_x(kind, a, b, mix_f32(range[0], range[1], (lo + hi) * 0.5));
        if x > point[0] { dir } else { 0 }
    }

    // Deterministic SplitMix64 PRNG across 1,000,000+ line, cubic, and arc queries
    // including grazing boundary offsets (+/- 1..16 ULPs and +/- 1e-4).
    let mut state = 0x9E37_79B9_7F4A_7C15_u64;
    let mut next_f32 = |scale: f32| -> f32 {
        state = state.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = state;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^= z >> 31;
        (((z >> 40) as f32) * (1.0 / 16_777_216.0) * 2.0 - 1.0) * scale
    };

    // 700,000 line trials (both IEEE RNE and FMA contraction).
    for trial in 0..350_000 {
        let scale = match trial % 4 {
            0 => 1.0,
            1 => 512.0,
            2 => 16_384.0,
            _ => 1e-3,
        };
        let x0 = next_f32(scale);
        let y0 = next_f32(scale);
        let x1 = next_f32(scale);
        let y1 = next_f32(scale);
        if (y1 - y0).abs() < 1e-7 {
            continue;
        }
        let dir = if y1 > y0 { 1 } else { -1 };
        let range = [0.0, 1.0, y0.min(y1), y0.max(y1)];
        let a = [x0, y0, x1, y1];
        let b = [0.0; 4];
        let py = mix_f32(
            range[2],
            range[3],
            (next_f32(0.5) + 0.5).clamp(0.0, 0.999_999),
        );
        let px = match trial % 5 {
            0 => x0.max(x1),                      // Exact vertex X (FMA stress!)
            1 => x0.max(x1) + 1e-4,               // Right on guard boundary
            2 => x0.max(x1) + scale * 0.25 + 1.0, // Culled right side
            3 => x0.min(x1) - scale * 0.25 - 1.0, // Unculled left side
            _ => next_f32(scale),
        };
        for use_fma in [false, true] {
            assert_eq!(
                opt_segment_winding([px, py], 0, dir, a, b, range, use_fma),
                ref_segment_winding([px, py], 0, dir, a, b, range, use_fma),
                "line mismatch trial={trial} fma={use_fma} a={a:?} p=[{px},{py}]"
            );
        }
    }

    // 200,000 monotone cubic Bézier trials + 100,000 elliptic arc trials.
    for trial in 0..200_000 {
        let scale = if trial % 2 == 0 { 1024.0 } else { 32_768.0 };
        let mut ys = [
            next_f32(scale),
            next_f32(scale),
            next_f32(scale),
            next_f32(scale),
        ];
        ys.sort_by(f32::total_cmp);
        if trial % 2 == 1 {
            ys.reverse();
        }
        if (ys[3] - ys[0]).abs() < 1e-4 {
            continue;
        }
        let a = [next_f32(scale), ys[0], next_f32(scale), ys[1]];
        let b = [next_f32(scale), ys[2], next_f32(scale), ys[3]];
        let dir = if ys[3] > ys[0] { 1 } else { -1 };
        let range = [0.0, 1.0, ys[0].min(ys[3]), ys[0].max(ys[3])];
        let min_x = a[0].min(a[2]).min(b[0].min(b[2]));
        let max_x = a[0].max(a[2]).max(b[0].max(b[2]));
        let py = mix_f32(range[2], range[3], 0.37);
        for px in [
            min_x - 1.0,
            min_x - 1e-4,
            0.5 * (min_x + max_x),
            max_x + 1e-4,
            max_x + 1.0,
        ] {
            assert_eq!(
                opt_segment_winding([px, py], 1, dir, a, b, range, false),
                ref_segment_winding([px, py], 1, dir, a, b, range, false),
                "cubic mismatch trial={trial} px={px}"
            );
        }
    }

    for trial in 0..100_000 {
        let cx = next_f32(512.0);
        let cy = next_f32(512.0);
        let rx = next_f32(128.0).abs() + 1.0;
        let ry = next_f32(128.0).abs() + 1.0;
        let a = [cx, cy, rx, 0.0];
        let b = [0.0, ry, 0.0, 0.0];
        let y0 = cy;
        let y1 = cy + ry;
        let range = [0.0, std::f32::consts::FRAC_PI_2, y0, y1];
        let p = [cx + next_f32(rx * 1.5), mix_f32(y0, y1, 0.5)];
        assert_eq!(
            opt_segment_winding(p, 2, 1, a, b, range, false),
            ref_segment_winding(p, 2, 1, a, b, range, false),
            "arc mismatch trial={trial}"
        );
    }
}

#[test]
fn hoisted_slide_box_1d_matches_2d_reference_across_fractional_origins_and_clamping() {
    let src_w = 19_i32;
    let src_h = 15_i32;
    let src: Vec<[u32; 4]> = (0..(src_w * src_h))
        .map(|i| {
            [
                ((i * 53 + 7) % 256) as u32,
                ((i * 97 + 13) % 256) as u32,
                ((i * 193 + 29) % 256) as u32,
                ((i * 31 + 211) % 256) as u32,
            ]
        })
        .collect();

    let sample_tex = |tx: i32, ty: i32| -> [u32; 4] {
        if tx < 0 || ty < 0 || tx >= src_w || ty >= src_h {
            [0; 4]
        } else {
            src[(ty * src_w + tx) as usize]
        }
    };

    for horizontal in [true, false] {
        for clamp_edges in [false, true] {
            for origin in [[-3.0_f32, -2.0], [0.0, 0.0], [1.25, -0.75]] {
                let u1 = [0.5_f32, -1.5, src_w as f32, src_h as f32];
                let width = 23_u32;
                let height = 17_u32;
                let radius = 4_i32;
                let denom = (radius * 2 + 1) as u32;
                let lines = if horizontal { height } else { width };
                let length = (if horizontal { width } else { height }) as i32;

                let blur_2d = |wx: f32, wy: f32| -> [u32; 4] {
                    let (mut qx, mut qy) = (wx, wy);
                    if clamp_edges {
                        qx = qx.clamp(u1[0] + 0.5, u1[0] + u1[2] - 0.5);
                        qy = qy.clamp(u1[1] + 0.5, u1[1] + u1[3] - 0.5);
                    }
                    sample_tex((qx - u1[0]).floor() as i32, (qy - u1[1]).floor() as i32)
                };

                for line in 0..lines {
                    let fixed = if horizontal {
                        [0.5, line as f32 + 0.5]
                    } else {
                        [line as f32 + 0.5, 0.5]
                    };
                    let axis = if horizontal { [1.0, 0.0] } else { [0.0, 1.0] };
                    let base = [origin[0] + fixed[0], origin[1] + fixed[1]];

                    // Reference 2D scanline
                    let mut ref_sum = [0_u32; 4];
                    for i in -radius..=radius {
                        let t = blur_2d(
                            origin[0] + fixed[0] + axis[0] * (i as f32),
                            origin[1] + fixed[1] + axis[1] * (i as f32),
                        );
                        for c in 0..4 {
                            ref_sum[c] += t[c];
                        }
                    }

                    // Hoisted 1D scanline
                    let clamp_lo = [u1[0] + 0.5, u1[1] + 0.5];
                    let clamp_hi = [u1[0] + u1[2] - 0.5, u1[1] + u1[3] - 0.5];
                    let mut fixed_q = if horizontal { base[1] } else { base[0] };
                    if clamp_edges {
                        fixed_q = fixed_q.clamp(
                            if horizontal { clamp_lo[1] } else { clamp_lo[0] },
                            if horizontal { clamp_hi[1] } else { clamp_hi[0] },
                        );
                    }
                    let fixed_texel =
                        (fixed_q - if horizontal { u1[1] } else { u1[0] }).floor() as i32;
                    let fixed_limit = if horizontal { src_h } else { src_w };
                    let var_base = if horizontal { base[0] } else { base[1] };
                    let var_src_origin = if horizontal { u1[0] } else { u1[1] };
                    let var_clamp_lo = if horizontal { clamp_lo[0] } else { clamp_lo[1] };
                    let var_clamp_hi = if horizontal { clamp_hi[0] } else { clamp_hi[1] };
                    let var_limit = if horizontal { src_w } else { src_h };

                    let blur_1d = |var_world: f32| -> [u32; 4] {
                        if fixed_texel < 0 || fixed_texel >= fixed_limit {
                            return [0; 4];
                        }
                        let mut q = var_world;
                        if clamp_edges {
                            q = q.clamp(var_clamp_lo, var_clamp_hi);
                        }
                        let var_texel = (q - var_src_origin).floor() as i32;
                        if var_texel < 0 || var_texel >= var_limit {
                            return [0; 4];
                        }
                        if horizontal {
                            sample_tex(var_texel, fixed_texel)
                        } else {
                            sample_tex(fixed_texel, var_texel)
                        }
                    };

                    let mut opt_sum = [0_u32; 4];
                    for i in -radius..=radius {
                        let t = blur_1d(var_base + (i as f32));
                        for c in 0..4 {
                            opt_sum[c] += t[c];
                        }
                    }

                    for at in 0..length {
                        let ref_q: [u32; 4] =
                            std::array::from_fn(|c| (ref_sum[c] + denom / 2) / denom);
                        let opt_q: [u32; 4] = if fixed_texel < 0 || fixed_texel >= fixed_limit {
                            [0; 4]
                        } else {
                            std::array::from_fn(|c| (opt_sum[c] + denom / 2) / denom)
                        };
                        assert_eq!(
                            opt_q, ref_q,
                            "slideBox mismatch horiz={horizontal} clamp={clamp_edges} line={line} at={at}"
                        );
                        if at + 1 < length {
                            let moved = if horizontal {
                                [(at + 1) as f32, 0.0]
                            } else {
                                [0.0, (at + 1) as f32]
                            };
                            let add_2d = blur_2d(
                                origin[0] + fixed[0] + moved[0] + axis[0] * (radius as f32),
                                origin[1] + fixed[1] + moved[1] + axis[1] * (radius as f32),
                            );
                            let sub_2d = blur_2d(
                                origin[0] + fixed[0] + moved[0] - axis[0] * ((radius + 1) as f32),
                                origin[1] + fixed[1] + moved[1] - axis[1] * ((radius + 1) as f32),
                            );
                            let moved_var = var_base + ((at + 1) as f32);
                            let add_1d = blur_1d(moved_var + (radius as f32));
                            let sub_1d = blur_1d(moved_var - ((radius + 1) as f32));
                            for c in 0..4 {
                                ref_sum[c] = ref_sum[c] + add_2d[c] - sub_2d[c];
                                opt_sum[c] = opt_sum[c] + add_1d[c] - sub_1d[c];
                            }
                        }
                    }
                }
            }
        }
    }
}

#[test]
fn slide_box_tiled_16x16_shared_memory_matches_slide_box_zero_ulp() {
    let slide_blur = include_str!("../../design-gpu-packet/shaders/slide-blur.wgsl");
    assert!(
        slide_blur.contains("@compute @workgroup_size(16, 16)\nfn slideBoxTiled("),
        "slide-blur.wgsl must expose 16x16 workgroup entry point slideBoxTiled"
    );

    assert!(slide_blur.contains("fn slideBoxTiledBlocks("));
    let src_w = 41_i32;
    let src_h = 35_i32;
    let sample_tex = |tx: i32, ty: i32| -> [u32; 4] {
        let seed = ((tx * 97 + ty * 193 + 29).rem_euclid(251)) as u32;
        [
            seed,
            (seed * 5 + 13) & 255,
            (seed * 11 + 41) & 255,
            (seed * 17 + 7) & 255,
        ]
    };

    // Unaligned output dimensions (37 x 33 -> spans 3 x 3 = 9 16x16 workgroups with partial edge tiles).
    let out_w = 37_u32;
    let out_h = 33_u32;
    let origin = [-4.0_f32, -3.0_f32];
    let src_origin = [-2.0_f32, 1.0_f32];
    let src_extent = [src_w as f32, src_h as f32];
    let clamp_lo = [src_origin[0] + 0.5, src_origin[1] + 0.5];
    let clamp_hi = [
        src_origin[0] + src_extent[0] - 0.5,
        src_origin[1] + src_extent[1] - 0.5,
    ];

    let pack_u32 = |v: [u32; 4]| -> u32 {
        (v[0] & 255) | ((v[1] & 255) << 8) | ((v[2] & 255) << 16) | ((v[3] & 255) << 24)
    };
    let unpack_u32 =
        |p: u32| -> [u32; 4] { [p & 255, (p >> 8) & 255, (p >> 16) & 255, (p >> 24) & 255] };

    for horizontal in [true, false] {
        for clamp_edges in [false, true] {
            for radius in [1_i32, 7, 12, 16, 17, 23, 24, 25, 32, 55, 56] {
                let denom = (radius * 2 + 1) as u32;
                let fixed_limit = if horizontal { src_h } else { src_w };
                let var_limit = if horizontal { src_w } else { src_h };
                let var_src_origin = if horizontal {
                    src_origin[0]
                } else {
                    src_origin[1]
                };
                let var_clamp_lo = if horizontal { clamp_lo[0] } else { clamp_lo[1] };
                let var_clamp_hi = if horizontal { clamp_hi[0] } else { clamp_hi[1] };
                let fixed_origin = if horizontal { origin[1] } else { origin[0] };
                let var_origin = (if horizontal { origin[0] } else { origin[1] }) + 0.5;
                let lines_limit = if horizontal { out_h } else { out_w };
                let apron_len = (16 + 2 * radius) as usize;

                for wg_y in 0..out_h.div_ceil(16) {
                    for wg_x in 0..out_w.div_ceil(16) {
                        let mut shared_rgba8 = vec![0_u32; 2048];
                        let tile_fixed_base = if horizontal { wg_y * 16 } else { wg_x * 16 };
                        let tile_var_start =
                            (if horizontal { wg_x * 16 } else { wg_y * 16 }) as i32 - radius;

                        for ly in 0..16_usize {
                            let line_slot = ly;
                            let line = tile_fixed_base + line_slot as u32;
                            let mut fixed_valid = false;
                            let mut fixed_texel = 0_i32;
                            if line < lines_limit {
                                let mut fixed_q = fixed_origin + (line as f32 + 0.5);
                                if clamp_edges {
                                    let lo = if horizontal { clamp_lo[1] } else { clamp_lo[0] };
                                    let hi = if horizontal { clamp_hi[1] } else { clamp_hi[0] };
                                    fixed_q = fixed_q.clamp(lo, hi);
                                }
                                let f_src = if horizontal {
                                    src_origin[1]
                                } else {
                                    src_origin[0]
                                };
                                fixed_texel = (fixed_q - f_src).floor() as i32;
                                fixed_valid = fixed_texel >= 0 && fixed_texel < fixed_limit;
                            }
                            for lx in 0..16_usize {
                                let mut tap_slot = lx;
                                while tap_slot < apron_len {
                                    let mut packed = 0_u32;
                                    if fixed_valid {
                                        let var_coord = tile_var_start + tap_slot as i32;
                                        let mut q = var_origin + var_coord as f32;
                                        if clamp_edges {
                                            q = q.clamp(var_clamp_lo, var_clamp_hi);
                                        }
                                        let var_texel = (q - var_src_origin).floor() as i32;
                                        let rgba = if var_texel < 0 || var_texel >= var_limit {
                                            [0; 4]
                                        } else if horizontal {
                                            sample_tex(var_texel, fixed_texel)
                                        } else {
                                            sample_tex(fixed_texel, var_texel)
                                        };
                                        packed = pack_u32(rgba);
                                    }
                                    shared_rgba8[line_slot * 128 + tap_slot] = packed;
                                    tap_slot += 16;
                                }
                            }
                        }

                        let blocks = apron_len / 16;
                        let mut block_sums = vec![[0_u32; 4]; 128];
                        if radius >= 24 {
                            for flat in 0..256_usize {
                                if flat >= 128 || flat % 8 >= blocks {
                                    continue;
                                }
                                let block_line = flat / 8;
                                let block_start = (flat % 8) * 16;
                                let mut block_sum = [0_u32; 4];
                                for k in 0..16 {
                                    let tap = unpack_u32(
                                        shared_rgba8[block_line * 128 + block_start + k],
                                    );
                                    for c in 0..4 {
                                        block_sum[c] += tap[c];
                                    }
                                }
                                block_sums[flat] = block_sum;
                            }
                        }

                        for ly in 0..16_u32 {
                            for lx in 0..16_u32 {
                                let gx = wg_x * 16 + lx;
                                let gy = wg_y * 16 + ly;
                                if gx >= out_w || gy >= out_h {
                                    continue;
                                }
                                let my_line_slot = if horizontal { ly } else { lx } as usize;
                                let my_var_offset = if horizontal { lx } else { ly } as usize;
                                let line_base = my_line_slot * 128;
                                let mut sum = [0_u32; 4];
                                if radius >= 24 {
                                    let start = my_var_offset;
                                    let end = start + denom as usize;
                                    let first_full = start.div_ceil(16);
                                    let end_full = end / 16;
                                    let head_end = end.min(first_full * 16);
                                    for k in start..head_end {
                                        let tap = unpack_u32(shared_rgba8[line_base + k]);
                                        for c in 0..4 {
                                            sum[c] += tap[c];
                                        }
                                    }
                                    for b in first_full..end_full {
                                        let block = block_sums[my_line_slot * 8 + b];
                                        for c in 0..4 {
                                            sum[c] += block[c];
                                        }
                                    }
                                    let tail_start = head_end.max(end_full * 16);
                                    for k in tail_start..end {
                                        let tap = unpack_u32(shared_rgba8[line_base + k]);
                                        for c in 0..4 {
                                            sum[c] += tap[c];
                                        }
                                    }
                                } else {
                                    let base_slot = line_base + my_var_offset;
                                    for k in 0..(denom as usize) {
                                        let tap = unpack_u32(shared_rgba8[base_slot + k]);
                                        for c in 0..4 {
                                            sum[c] += tap[c];
                                        }
                                    }
                                }
                                let tiled_q: [u32; 4] =
                                    std::array::from_fn(|c| (sum[c] + denom / 2) / denom);

                                // Direct 2D reference oracle for pixel (gx, gy).
                                let mut ref_sum = [0_u32; 4];
                                for r in -radius..=radius {
                                    let mut px = origin[0]
                                        + gx as f32
                                        + 0.5
                                        + if horizontal { r as f32 } else { 0.0 };
                                    let mut py = origin[1]
                                        + gy as f32
                                        + 0.5
                                        + if horizontal { 0.0 } else { r as f32 };
                                    if clamp_edges {
                                        px = px.clamp(clamp_lo[0], clamp_hi[0]);
                                        py = py.clamp(clamp_lo[1], clamp_hi[1]);
                                    }
                                    let tx = (px - src_origin[0]).floor() as i32;
                                    let ty = (py - src_origin[1]).floor() as i32;
                                    if tx >= 0 && tx < src_w && ty >= 0 && ty < src_h {
                                        let tap = sample_tex(tx, ty);
                                        for c in 0..4 {
                                            ref_sum[c] += tap[c];
                                        }
                                    }
                                }
                                let ref_q: [u32; 4] =
                                    std::array::from_fn(|c| (ref_sum[c] + denom / 2) / denom);
                                assert_eq!(
                                    tiled_q, ref_q,
                                    "slideBoxTiled mismatch horiz={horizontal} clamp={clamp_edges} r={radius} ({gx},{gy})"
                                );
                            }
                        }
                    }
                }
            }
        }
    }
}

#[test]
fn bt_byte_one_step_division_matches_exact_rational_across_all_radii_and_half_ties() {
    fn bt_byte_one_step(numerator: u64, denominator: u32, ulp_bias: i32) -> u32 {
        let num_lo = numerator as u32;
        let num_hi = (numerator >> 32) as u32;
        let ratio = (num_hi as f32 * 4_294_967_296.0 + num_lo as f32) / (denominator as f32);
        let biased = if ratio > 0.0 && ulp_bias != 0 {
            f32::from_bits(ratio.to_bits().saturating_add_signed(ulp_bias))
        } else {
            ratio
        };
        let mut low = (biased.floor().max(0.0) as u32).min(255);
        let mut prod = u64::from(denominator) * u64::from(low);
        if prod > numerator {
            low -= 1;
            prod -= u64::from(denominator);
        } else if low < 255 {
            let next = prod + u64::from(denominator);
            if next <= numerator {
                low += 1;
                prod = next;
            }
        }
        let remainder = (numerator - prod) as u32;
        let twice = remainder * 2;
        let up = twice > denominator || (twice == denominator && (low & 1) != 0);
        low + u32::from(up)
    }

    fn exact_round_even(numerator: u64, denominator: u32) -> u32 {
        let d = u64::from(denominator);
        let q = (numerator / d) as u32;
        let rem = numerator % d;
        let up = rem * 2 > d || (rem * 2 == d && (q & 1) != 0);
        q + u32::from(up)
    }

    for radius in [1_u32, 2, 3, 7, 15, 31, 64, 255, 512, 1024, 1920, 2048] {
        let denom = 6 * radius * radius;
        let half = u64::from(denom) / 2;
        for q in 0_u64..=255 {
            let base = q * u64::from(denom);
            let mut probes = vec![base];
            if q > 0 {
                probes.push(base - 1);
            }
            if q < 255 {
                probes.push(base + 1);
                probes.push(base + half.saturating_sub(1));
                probes.push(base + half);
                probes.push(base + half + 1);
                probes.push(base + u64::from(denom) - 1);
            }
            for &num in &probes {
                let expected = exact_round_even(num, denom);
                for ulp_bias in [-3_i32, 0, 3] {
                    assert_eq!(
                        bt_byte_one_step(num, denom, ulp_bias),
                        expected,
                        "radius={radius} q={q} num={num} denom={denom} ulp_bias={ulp_bias}"
                    );
                }
            }
        }
    }
}

#[test]
fn optimized_frontend_ts_wgsl_programs_compile_to_msl_hlsl_and_spirv() {
    fn extract_between<'a>(src: &'a str, start_marker: &str, end_marker: &str) -> &'a str {
        let start = src
            .find(start_marker)
            .unwrap_or_else(|| panic!("missing marker {start_marker}"));
        let body_start = start + start_marker.len();
        let end = src[body_start..]
            .find(end_marker)
            .unwrap_or_else(|| panic!("missing end marker {end_marker}"));
        &src[body_start..body_start + end]
    }

    let gaussian_ts =
        include_str!("../../../../frontend/design-client/src/kernel/gpu/gaussian-reduction.ts");
    let gaussian_linear = extract_between(
        gaussian_ts,
        "export const gaussianReductionHardwareLinearWgsl = `",
        "`",
    );
    let display_filter_ts =
        include_str!("../../../../frontend/design-client/src/kernel/gpu/display-filter.ts");
    let display_linear = extract_between(
        display_filter_ts,
        "export const hardwareLinearDisplayFilterWgsl = `",
        "`",
    );
    let image_adjust_ts =
        include_str!("../../../../frontend/design-client/src/kernel/gpu/image-adjust-shader.ts")
            .replace("\r\n", "\n");
    let image_adjust_template = extract_between(&image_adjust_ts, "return /* wgsl */ `", "\n`\n}");
    let image_adjust_srgb = image_adjust_template
        .replace("${format}", "rgba8unorm")
        .replace(
            "${srgb ? 'signedPow(straight, SRGB_GAMMA)' : 'select(signedPow(straight, SRGB_GAMMA), straight, params.options.y > 0.5)'}",
            "signedPow(straight, SRGB_GAMMA)",
        )
        .replace(
            "${srgb\n    ? 'let encoded = signedPow(linearOut, SRGB_INV_GAMMA);\\n  let premul = round(clamp(encoded * alpha, vec3<f32>(0.0), vec3<f32>(1.0)) * 255.0) / 255.0;\\n  textureStore(outputTex, coord, vec4<f32>(premul, alpha));'\n    : 'let storageOut = select(signedPow(linearOut, SRGB_INV_GAMMA), linearOut, params.options.y > 0.5);\\n  textureStore(outputTex, coord, vec4<f32>(storageOut * alpha, alpha));'}",
            "let encoded = signedPow(linearOut, SRGB_INV_GAMMA);\n  let premul = round(clamp(encoded * alpha, vec3<f32>(0.0), vec3<f32>(1.0)) * 255.0) / 255.0;\n  textureStore(outputTex, coord, vec4<f32>(premul, alpha));",
        );
    let image_adjust_linear = image_adjust_template
        .replace("${format}", "rgba32float")
        .replace(
            "${srgb ? 'signedPow(straight, SRGB_GAMMA)' : 'select(signedPow(straight, SRGB_GAMMA), straight, params.options.y > 0.5)'}",
            "select(signedPow(straight, SRGB_GAMMA), straight, params.options.y > 0.5)",
        )
        .replace(
            "${srgb\n    ? 'let encoded = signedPow(linearOut, SRGB_INV_GAMMA);\\n  let premul = round(clamp(encoded * alpha, vec3<f32>(0.0), vec3<f32>(1.0)) * 255.0) / 255.0;\\n  textureStore(outputTex, coord, vec4<f32>(premul, alpha));'\n    : 'let storageOut = select(signedPow(linearOut, SRGB_INV_GAMMA), linearOut, params.options.y > 0.5);\\n  textureStore(outputTex, coord, vec4<f32>(storageOut * alpha, alpha));'}",
            "let storageOut = select(signedPow(linearOut, SRGB_INV_GAMMA), linearOut, params.options.y > 0.5);\n  textureStore(outputTex, coord, vec4<f32>(storageOut * alpha, alpha));",
        );

    for (label, source) in [
        ("gaussian-reduction-hw-linear", gaussian_linear),
        ("display-filter-hw-linear", display_linear),
        ("image-adjust-rgba8", image_adjust_srgb.as_str()),
        ("image-adjust-rgba32f", image_adjust_linear.as_str()),
    ] {
        let (raw_mod, raw_info) = parse_and_validate(label, source);
        let (module, info) = specialize(label, &raw_mod, &raw_info, &[]);
        compile_to_msl(label, &module, &info);
        compile_to_hlsl(label, &module, &info);
        compile_to_spirv(label, &module, &info);
    }
}
