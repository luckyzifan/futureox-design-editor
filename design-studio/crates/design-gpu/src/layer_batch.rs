//! Plan-invariant multi-layer fused compositing (`photocraft` `batch.rs` +
//! `fs_layerbatch_normal` pattern).
//!
//! Fuses up to `MAX_LAYER_BATCH` (4) consecutive plain normal-blended layers
//! targeting the same surface into ONE fragment pass, cutting framebuffer reads
//! and ping-pong render-pass barriers by up to 4x.
//!
//! Critical determinism invariant (`run_starts`):
//! - Layer grouping depends ONLY on the static compositing plan (never on prefix
//!   cache state).
//! - Prefix checkpoints only capture and resume at `run_starts` indices, so a
//!   layer is always evaluated in the same fused/solo kernel regardless of cache
//!   history (eliminating 1 LSB FMA divergence across D3D12/Metal/Vulkan).
//! - Uses a distinct vertex entry point (`vs_layerbatch_normal`) to avoid the
//!   `wgpu-hal` D3D12 FXC shared-vertex-blob refcount crash (`gfx-rs/wgpu#10547`).

/// Maximum consecutive plain normal-blended layers fused into one pass.
pub const MAX_LAYER_BATCH: usize = 4;

/// Static eligibility descriptor for one compositing operation in a layer list.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BatchableLayer {
    /// True iff this layer composites with `Normal` blend, no clip/mask/backdrop
    /// dependency on intermediate states, and uniform opacity in `(0, 1]`.
    pub plain_normal: bool,
    /// True iff this layer reads the destination backdrop (e.g. background blur,
    /// glass, non-normal blend). Must never be fused inside a batch.
    pub reads_backdrop: bool,
}

/// Partition a static layer sequence into fused runs of length `1..=MAX_LAYER_BATCH`.
///
/// `runs[i] > 1` means pass `i` fuses layers `i .. i + runs[i]` into one GPU
/// pass, and entries `i + 1 .. i + runs[i]` have `runs[j] == 0` (consumed).
pub fn plan_layer_batch_runs(layers: &[BatchableLayer]) -> Vec<usize> {
    let n = layers.len();
    let mut runs = vec![0usize; n];
    let mut i = 0usize;
    while i < n {
        if !layers[i].plain_normal || layers[i].reads_backdrop {
            runs[i] = 1;
            i += 1;
            continue;
        }
        let mut len = 1usize;
        while len < MAX_LAYER_BATCH
            && i + len < n
            && layers[i + len].plain_normal
            && !layers[i + len].reads_backdrop
        {
            len += 1;
        }
        runs[i] = len;
        i += len;
    }
    runs
}

/// Plan-invariant resumable checkpoint boundaries (`starts[i] == true` iff
/// index `i` begins a run, or `i == runs.len()`). Prefix caches only capture
/// and restore at these boundaries so batched vs solo code paths never drift.
pub fn run_starts(runs: &[usize]) -> Vec<bool> {
    let mut starts = vec![false; runs.len() + 1];
    starts[runs.len()] = true;
    for (i, &len) in runs.iter().enumerate() {
        if len > 0 {
            starts[i] = true;
        }
    }
    starts
}

/// Uniform payload for `LAYER_BATCH_SHADER` (256 bytes, 16-byte aligned).
///
/// Layout:
/// - `dst_rect`: `[dst_x, dst_y, dst_w, dst_h]`
/// - `layer_rects[4]`: `[x, y, w, h]` for each of the 4 input textures
/// - `opacities`: `[op0, op1, op2, op3]`
/// - `meta`: `[count, byte_quantize, 0, 0]`
#[repr(C)]
#[derive(Clone, Copy, Debug)]
pub struct LayerBatchUniforms {
    pub dst_rect: [f32; 4],
    pub layer_rects: [[f32; 4]; MAX_LAYER_BATCH],
    pub opacities: [f32; MAX_LAYER_BATCH],
    pub meta: [f32; 4],
}

impl LayerBatchUniforms {
    pub fn to_bytes(&self) -> [u8; 112] {
        let mut out = [0u8; 112];
        let mut offset = 0usize;
        let mut push4 = |v: [f32; 4]| {
            for f in v {
                out[offset..offset + 4].copy_from_slice(&f.to_le_bytes());
                offset += 4;
            }
        };
        push4(self.dst_rect);
        for r in self.layer_rects {
            push4(r);
        }
        push4(self.opacities);
        push4(self.meta);
        out
    }
}

/// Standalone WGSL shader fusing up to 4 premultiplied normal-blended source
/// layers over a destination surface in a single fragment pass.
///
/// Exactness modes (`params.meta.y`):
/// - `0.0`: Managed RGBA32F using exact RN32 IEEE-754 `addRN`/`mulRN` (matches
///   `vector.wgsl` mode 3/29 bit-for-bit, zero FMA contraction drift).
/// - `1.0`: Standard RGBA8 normal source-over matching `vector.wgsl` mode 3.
/// - `2.0`: Exact Q16 integer RGBA8 normal source-over matching `vector.wgsl` mode 29.
pub const LAYER_BATCH_SHADER: &str = r#"
struct BatchParams {
    dst_rect: vec4<f32>,
    layer0: vec4<f32>,
    layer1: vec4<f32>,
    layer2: vec4<f32>,
    layer3: vec4<f32>,
    opacities: vec4<f32>,
    flags: vec4<f32>,
};

@group(0) @binding(0) var<uniform> params: BatchParams;
@group(0) @binding(1) var dst_tex: texture_2d<f32>;
@group(0) @binding(2) var src0_tex: texture_2d<f32>;
@group(0) @binding(3) var src1_tex: texture_2d<f32>;
@group(0) @binding(4) var src2_tex: texture_2d<f32>;
@group(0) @binding(5) var src3_tex: texture_2d<f32>;

fn wideMultiply(a: u32, b: u32) -> vec2<u32> {
    let a0 = a & 65535u;
    let a1 = a >> 16u;
    let b0 = b & 65535u;
    let b1 = b >> 16u;
    let p0 = a0 * b0;
    let p1 = a1 * b0;
    let p2 = a0 * b1;
    let carry = (p0 >> 16u) + (p1 & 65535u) + (p2 & 65535u);
    return vec2<u32>((p0 & 65535u) | (carry << 16u), a1 * b1 + (p1 >> 16u) + (p2 >> 16u) + (carry >> 16u));
}

fn highestBit(input: u32) -> u32 {
    return firstLeadingBit(input | 1u);
}

fn shiftJam(value: u32, shift: u32) -> u32 {
    if (shift == 0u) {
        return value;
    }
    if (shift >= 32u) {
        return select(0u, 1u, value != 0u);
    }
    return (value >> shift) | select(0u, 1u, (value << (32u - shift)) != 0u);
}

fn packRN(sign: u32, input: u32, power: i32) -> f32 {
    var sig = input;
    var exponent = power;
    if (exponent < 1) {
        sig = shiftJam(sig, u32(1 - exponent));
        exponent = 1;
    }
    var mantissa = sig >> 3u;
    let tail = sig & 7u;
    if (tail > 4u || (tail == 4u && (mantissa & 1u) != 0u)) {
        mantissa = mantissa + 1u;
    }
    if (mantissa >= 0x1000000u) {
        mantissa = mantissa >> 1u;
        exponent = exponent + 1;
    }
    if (exponent >= 255) {
        return bitcast<f32>(sign | 0x7f800000u);
    }
    if (mantissa < 0x800000u) {
        exponent = 0;
    }
    return bitcast<f32>(sign | (u32(exponent) << 23u) | (mantissa & 0x7fffffu));
}

fn addRN(a: f32, b: f32) -> f32 {
    var aa = bitcast<u32>(a);
    var bb = bitcast<u32>(b);
    if ((aa & 0x7fffffffu) < (bb & 0x7fffffffu)) {
        let tmp = aa;
        aa = bb;
        bb = tmp;
    }
    let sign = aa & 0x80000000u;
    let ae = (aa >> 23u) & 255u;
    let be = (bb >> 23u) & 255u;
    if (ae == 255u) {
        return a + b;
    }
    var exponent = i32(max(ae, 1u));
    let ma = ((aa & 0x7fffffu) | select(0u, 0x800000u, ae != 0u)) << 3u;
    let mb = shiftJam(((bb & 0x7fffffu) | select(0u, 0x800000u, be != 0u)) << 3u, u32(exponent) - max(be, 1u));
    var sum = ma + mb;
    if (((aa ^ bb) & 0x80000000u) != 0u) {
        sum = ma - mb;
        if (sum == 0u) {
            return 0.0;
        }
    }
    if (sum >= 0x8000000u) {
        sum = shiftJam(sum, 1u);
        exponent = exponent + 1;
    } else if (sum < 0x4000000u) {
        let shift = min(26u - highestBit(sum), u32(exponent - 1));
        sum = sum << shift;
        exponent = exponent - i32(shift);
    }
    return packRN(sign, sum, exponent);
}

fn mulRN(a: f32, b: f32) -> f32 {
    let aa = bitcast<u32>(a);
    let bb = bitcast<u32>(b);
    let sign = (aa ^ bb) & 0x80000000u;
    let ae = (aa >> 23u) & 255u;
    let be = (bb >> 23u) & 255u;
    if (ae == 255u || be == 255u) {
        return a * b;
    }
    var ma = (aa & 0x7fffffu) | select(0u, 0x800000u, ae != 0u);
    var mb = (bb & 0x7fffffu) | select(0u, 0x800000u, be != 0u);
    if (ma == 0u || mb == 0u) {
        return bitcast<f32>(sign);
    }
    var ea = i32(max(ae, 1u));
    var eb = i32(max(be, 1u));
    let sa = 23u - highestBit(ma);
    let sb = 23u - highestBit(mb);
    ma = ma << sa;
    mb = mb << sb;
    ea = ea - i32(sa);
    eb = eb - i32(sb);
    let product = wideMultiply(ma, mb);
    let top = 46u + (product.y >> 15u);
    let shift = top - 26u;
    let sig = (product.x >> shift) | (product.y << (32u - shift)) | select(0u, 1u, (product.x & ((1u << shift) - 1u)) != 0u);
    return packRN(sign, sig, ea + eb - 127 + i32(top) - 46);
}

fn addRN4(a: vec4<f32>, b: vec4<f32>) -> vec4<f32> {
    return vec4<f32>(addRN(a.x, b.x), addRN(a.y, b.y), addRN(a.z, b.z), addRN(a.w, b.w));
}

fn mulRN4(a: vec4<f32>, b: vec4<f32>) -> vec4<f32> {
    return vec4<f32>(mulRN(a.x, b.x), mulRN(a.y, b.y), mulRN(a.z, b.z), mulRN(a.w, b.w));
}

@vertex
fn vs_layerbatch_normal(@builtin(vertex_index) idx: u32) -> @builtin(position) vec4<f32> {
    let x = f32((idx << 1u) & 2u);
    let y = f32(idx & 2u);
    return vec4<f32>(x * 2.0 - 1.0, 1.0 - y * 2.0, 0.0, 1.0);
}

fn load_layer(tex: texture_2d<f32>, rect: vec4<f32>, world_px: vec2<i32>) -> vec4<f32> {
    let rel = world_px - vec2<i32>(i32(rect.x), i32(rect.y));
    let size = vec2<i32>(i32(rect.z), i32(rect.w));
    if (rel.x < 0 || rel.y < 0 || rel.x >= size.x || rel.y >= size.y) {
        return vec4<f32>(0.0);
    }
    return textureLoad(tex, rel, 0);
}

fn blend_normal_step(dst: vec4<f32>, src_raw: vec4<f32>, opacity: f32, mode_kind: u32) -> vec4<f32> {
    if (mode_kind == 2u) {
        let dst_u = vec4<u32>(round(clamp(dst, vec4<f32>(0.0), vec4<f32>(1.0)) * 255.0));
        let src_u = vec4<u32>(round(clamp(src_raw, vec4<f32>(0.0), vec4<f32>(1.0)) * 255.0));
        let weight = u32(round(clamp(opacity, 0.0, 1.0) * 65535.0));
        let denominator = 16711425u;
        let numerator = dst_u * (denominator - src_u.a * weight) + src_u * (255u * weight);
        let q = numerator / vec4<u32>(denominator);
        let rem = numerator - q * denominator;
        return vec4<f32>(q + select(vec4<u32>(0u), vec4<u32>(1u), rem * 2u > vec4<u32>(denominator))) / 255.0;
    }
    if (mode_kind == 1u) {
        let src = src_raw * opacity;
        if (src.a <= 0.0) {
            return dst;
        }
        if (dst.a <= 0.0) {
            return round(clamp(src, vec4<f32>(0.0), vec4<f32>(1.0)) * 255.0) / 255.0;
        }
        let out_c = src + dst * (1.0 - src.a);
        return round(clamp(out_c, vec4<f32>(0.0), vec4<f32>(1.0)) * 255.0) / 255.0;
    }
    // mode_kind == 0u: exact RN32 float compositing matching vector.wgsl mode 3/29.
    let src = mulRN4(src_raw, vec4<f32>(opacity));
    if (src.a <= 0.0) {
        return dst;
    }
    if (dst.a <= 0.0) {
        return src;
    }
    return addRN4(src, mulRN4(dst, vec4<f32>(addRN(1.0, -src.a))));
}

@fragment
fn fs_layerbatch_normal(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
    let local_px = vec2<i32>(floor(pos.xy));
    let world_px = local_px + vec2<i32>(i32(params.dst_rect.x), i32(params.dst_rect.y));
    let count = u32(params.flags.x);
    let mode_kind = u32(params.flags.y);

    var acc = textureLoad(dst_tex, local_px, 0);
    if (count >= 1u) {
        acc = blend_normal_step(acc, load_layer(src0_tex, params.layer0, world_px), params.opacities.x, mode_kind);
    }
    if (count >= 2u) {
        acc = blend_normal_step(acc, load_layer(src1_tex, params.layer1, world_px), params.opacities.y, mode_kind);
    }
    if (count >= 3u) {
        acc = blend_normal_step(acc, load_layer(src2_tex, params.layer2, world_px), params.opacities.z, mode_kind);
    }
    if (count >= 4u) {
        acc = blend_normal_step(acc, load_layer(src3_tex, params.layer3, world_px), params.opacities.w, mode_kind);
    }
    return acc;
}
"#;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plan_runs_groups_up_to_four_and_marks_plan_invariant_starts() {
        let plain = BatchableLayer {
            plain_normal: true,
            reads_backdrop: false,
        };
        let blur = BatchableLayer {
            plain_normal: false,
            reads_backdrop: true,
        };
        let layers = [plain, plain, plain, plain, plain, blur, plain, plain];
        let runs = plan_layer_batch_runs(&layers);
        assert_eq!(runs, vec![4, 0, 0, 0, 1, 1, 2, 0]);
        let starts = run_starts(&runs);
        assert_eq!(
            starts,
            vec![true, false, false, false, true, true, true, false, true]
        );
    }

    #[test]
    fn layer_batch_wgsl_passes_naga_validation() {
        let module = naga::front::wgsl::parse_str(LAYER_BATCH_SHADER)
            .expect("LAYER_BATCH_SHADER must parse as valid WGSL");
        let mut validator = naga::valid::Validator::new(
            naga::valid::ValidationFlags::all(),
            naga::valid::Capabilities::all(),
        );
        validator
            .validate(&module)
            .expect("LAYER_BATCH_SHADER must pass full Naga validation");
    }
}
