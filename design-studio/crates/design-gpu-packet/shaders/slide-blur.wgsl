// Integer uniform-box blur. One lane owns one scanline and advances a byte sum,
// matching the mode-22 byte box: round(sample*255), then the exact rounded mean
// of the byte sum via exact_box_mean.
struct Params { values: array<vec4<f32>, 64> }
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var source_tex: texture_2d<f32>;
@group(0) @binding(2) var output_tex: texture_storage_2d<rgba8unorm, write>;

fn u(i: u32) -> vec4<f32> { return params.values[i]; }

// Exact floor((sum + d / 2) / d) for odd d = 2r + 1 with d <= 1025 and
// 0 <= sum <= 255 * d. `n = sum + d / 2` is below 2^24 and therefore exact
// in f32. `inv = 1.0 / f32(d)` (precomputed per invocation) gives a truncated
// estimate no more than one away from the quotient; integer comparisons repair
// the remainder. The `q > 0` guard keeps the decrement safe when q is zero.
fn exact_box_mean(sum: vec4<u32>, denom: u32, inv: f32) -> vec4<u32> {
  let denom_v = vec4<u32>(denom);
  let n = sum + vec4<u32>(denom / 2u);
  var q = vec4<u32>(vec4<f32>(n) * vec4<f32>(inv));
  let nonzero = select(vec4<u32>(0u), vec4<u32>(1u), q > vec4<u32>(0u));
  q = q - select(vec4<u32>(0u), nonzero, q * denom_v > n);
  q = q + select(vec4<u32>(0u), vec4<u32>(1u), (q + vec4<u32>(1u)) * denom_v <= n);
  return q;
}

fn blur_tap_1d(
  var_world: f32,
  var_src_origin: f32,
  var_clamp_lo: f32,
  var_clamp_hi: f32,
  var_limit: i32,
  fixed_texel: i32,
  horizontal: bool,
  clamp_edges: bool,
) -> vec4<u32> {
  var q = var_world;
  if (clamp_edges) {
    q = clamp(q, var_clamp_lo, var_clamp_hi);
  }
  let var_texel = i32(floor(q - var_src_origin));
  if (var_texel < 0 || var_texel >= var_limit) {
    return vec4<u32>(0u);
  }
  let texel = select(vec2<i32>(fixed_texel, var_texel), vec2<i32>(var_texel, fixed_texel), horizontal);
  return vec4<u32>(round(textureLoad(source_tex, texel, 0) * 255.0));
}

@compute @workgroup_size(64)
fn slideBox(@builtin(workgroup_id) group: vec3<u32>, @builtin(local_invocation_index) lane: u32) {
  let u0 = u(0u);
  let u1 = u(1u);
  let u9 = u(9u);
  let horizontal = u9.y < 0.5;
  let origin = u0.xy;
  let width = u32(u0.z);
  let height = u32(u0.w);
  let radius = i32(u9.x);
  if (radius <= 0) { return; }
  let denom = u32(radius * 2 + 1);
  let inv = 1.0 / f32(denom);
  let lines = select(width, height, horizontal);
  let length = i32(select(height, width, horizontal));
  let line = group.x * 64u + lane;
  if (line >= lines || length <= 0) { return; }

  let clamp_edges = u9.z > 0.5;
  let src_origin = u1.xy;
  let src_extent = u1.zw;
  let src_size = vec2<i32>(vec2<f32>(src_extent));
  let clamp_lo = src_origin + vec2<f32>(0.5);
  let clamp_hi = src_origin + src_extent - vec2<f32>(0.5);
  let fixed = select(vec2<f32>(f32(line) + 0.5, 0.5), vec2<f32>(0.5, f32(line) + 0.5), horizontal);
  let base = origin + fixed;

  var fixed_q = select(base.x, base.y, horizontal);
  if (clamp_edges) {
    fixed_q = clamp(
      fixed_q,
      select(clamp_lo.x, clamp_lo.y, horizontal),
      select(clamp_hi.x, clamp_hi.y, horizontal),
    );
  }
  let fixed_texel = i32(floor(fixed_q - select(src_origin.x, src_origin.y, horizontal)));
  let fixed_limit = select(src_size.x, src_size.y, horizontal);
  let line_i = i32(line);
  if (fixed_texel < 0 || fixed_texel >= fixed_limit) {
    for (var at = 0; at < length; at = at + 1) {
      let tex = select(vec2<i32>(line_i, at), vec2<i32>(at, line_i), horizontal);
      textureStore(output_tex, tex, vec4<f32>(0.0));
    }
    return;
  }

  let var_base = select(base.y, base.x, horizontal);
  let var_src_origin = select(src_origin.y, src_origin.x, horizontal);
  let var_clamp_lo = select(clamp_lo.y, clamp_lo.x, horizontal);
  let var_clamp_hi = select(clamp_hi.y, clamp_hi.x, horizontal);
  let var_limit = select(src_size.y, src_size.x, horizontal);
  let r_f = f32(radius);
  let r1_f = f32(radius + 1);

  var sum = vec4<u32>(0u);
  for (var i = -radius; i <= radius; i = i + 1) {
    sum = sum + blur_tap_1d(
      var_base + f32(i),
      var_src_origin,
      var_clamp_lo,
      var_clamp_hi,
      var_limit,
      fixed_texel,
      horizontal,
      clamp_edges,
    );
  }
  for (var at = 0; at < length; at = at + 1) {
    let q = exact_box_mean(sum, denom, inv);
    let tex = select(vec2<i32>(line_i, at), vec2<i32>(at, line_i), horizontal);
    textureStore(output_tex, tex, vec4<f32>(vec4<f32>(q) / 255.0));
    if (at + 1 < length) {
      let moved_var = var_base + f32(at + 1);
      sum = sum
        + blur_tap_1d(
            moved_var + r_f,
            var_src_origin,
            var_clamp_lo,
            var_clamp_hi,
            var_limit,
            fixed_texel,
            horizontal,
            clamp_edges,
          )
        - blur_tap_1d(
            moved_var - r1_f,
            var_src_origin,
            var_clamp_lo,
            var_clamp_hi,
            var_limit,
            fixed_texel,
            horizontal,
            clamp_edges,
          );
    }
  }
}

// 16x16 2D workgroup shared-memory coalesced box blur (`radius <= 56`).
// All 256 invocations cooperatively load the `16 x (16 + 2 * radius)` source
// apron once into bank-conflict-padded `var<workgroup>` SRAM (`16 * 132 * 4B`
// = 8,448 bytes, safely within WebGPU's 16 KiB minimum limit), then compute
// all 256 output texels in parallel with 0-ULP byte parity against `slideBox`.
const TILED_MAX_RADIUS: i32 = 56;
const TILED_STRIDE: u32 = 132u;

var<workgroup> shared_rgba8: array<u32, 2112>;
var<workgroup> shared_block_sums: array<vec2<u32>, 128>;

fn pack_rgba8_u32(v: vec4<u32>) -> u32 {
  return (v.x & 255u) | ((v.y & 255u) << 8u) | ((v.z & 255u) << 16u) | ((v.w & 255u) << 24u);
}

// Pair R/B and G/A in disjoint 16-bit lanes. At most 113 samples
// contribute to a result, so each sum is <= 113 * 255 = 28,815.
// Do not use these helpers in the unrestricted slideBox fallback.
fn paired_bytes(p: u32) -> vec2<u32> {
  return vec2<u32>(p, p >> 8u) & vec2<u32>(0x00ff00ffu);
}

fn store_tile_mean(at: vec2<u32>, sum: vec2<u32>, window: u32, inv: f32) {
  let rgba = vec4<u32>(sum & vec2<u32>(65535u), sum >> vec2<u32>(16u));
  let mean = exact_box_mean(rgba, window, inv);
  textureStore(output_tex, at, vec4<f32>(mean) / 255.0);
}

fn loadSlideTile(group: vec3<u32>, local_id: vec3<u32>) {
  let u0 = u(0u);
  let u1 = u(1u);
  let u9 = u(9u);
  let horizontal = u9.y < 0.5;
  let origin = u0.xy;
  let width = u32(u0.z);
  let height = u32(u0.w);
  let radius = i32(u9.x);
  let clamp_edges = u9.z > 0.5;
  let src_origin = u1.xy;
  let src_extent = u1.zw;
  let src_size = vec2<i32>(vec2<f32>(src_extent));
  let clamp_lo = src_origin + vec2<f32>(0.5);
  let clamp_hi = src_origin + src_extent - vec2<f32>(0.5);
  let fixed_limit = select(src_size.x, src_size.y, horizontal);
  let var_limit = select(src_size.y, src_size.x, horizontal);
  let var_src_origin = select(src_origin.y, src_origin.x, horizontal);
  let var_clamp_lo = select(clamp_lo.y, clamp_lo.x, horizontal);
  let var_clamp_hi = select(clamp_hi.y, clamp_hi.x, horizontal);
  let fixed_origin = select(origin.x, origin.y, horizontal);
  let var_origin = select(origin.y, origin.x, horizontal) + 0.5;

  let lx = local_id.x;
  let ly = local_id.y;
  let flat_lane = ly * 16u + lx;
  let apron_len = u32(16 + 2 * radius);
  let total_samples = 16u * apron_len;
  let tile_fixed_base = select(group.x * 16u, group.y * 16u, horizontal);
  let tile_var_start = i32(select(group.y * 16u, group.x * 16u, horizontal)) - radius;
  let lines_limit = select(width, height, horizontal);

  var idx = flat_lane;
  loop {
    if (idx >= total_samples) {
      break;
    }
    let line_slot = idx / apron_len;
    let tap_slot = idx % apron_len;
    let line = tile_fixed_base + line_slot;
    var packed = 0u;
    if (line < lines_limit) {
      var fixed_q = fixed_origin + (f32(line) + 0.5);
      if (clamp_edges) {
        fixed_q = clamp(
          fixed_q,
          select(clamp_lo.x, clamp_lo.y, horizontal),
          select(clamp_hi.x, clamp_hi.y, horizontal),
        );
      }
      let fixed_texel = i32(floor(fixed_q - select(src_origin.x, src_origin.y, horizontal)));
      if (fixed_texel >= 0 && fixed_texel < fixed_limit) {
        let var_coord = tile_var_start + i32(tap_slot);
        let rgba = blur_tap_1d(
          var_origin + f32(var_coord),
          var_src_origin,
          var_clamp_lo,
          var_clamp_hi,
          var_limit,
          fixed_texel,
          horizontal,
          clamp_edges,
        );
        packed = pack_rgba8_u32(rgba);
      }
    }
    shared_rgba8[line_slot * TILED_STRIDE + tap_slot] = packed;
    idx = idx + 256u;
  }

  workgroupBarrier();
}

@compute @workgroup_size(16, 16)
fn slideBoxTiled(
  @builtin(workgroup_id) group: vec3<u32>,
  @builtin(local_invocation_id) local_id: vec3<u32>,
) {
  let u0 = u(0u);
  let u9 = u(9u);
  let horizontal = u9.y < 0.5;
  let width = u32(u0.z);
  let height = u32(u0.w);
  let radius = i32(u9.x);
  if (radius <= 0 || radius > TILED_MAX_RADIUS || width == 0u || height == 0u) {
    return;
  }

  loadSlideTile(group, local_id);
  let lx = local_id.x;
  let ly = local_id.y;
  let gx = group.x * 16u + lx;
  let gy = group.y * 16u + ly;
  if (gx >= width || gy >= height) {
    return;
  }

  let my_line_slot = select(lx, ly, horizontal);
  let my_var_offset = select(ly, lx, horizontal);
  let base_slot = my_line_slot * TILED_STRIDE + my_var_offset;
  let window = u32(radius * 2 + 1);
  let inv = 1.0 / f32(window);
  var sum = vec2<u32>(0u);
  for (var k = 0u; k < window; k = k + 1u) {
    sum = sum + paired_bytes(shared_rgba8[base_slot + k]);
  }
  store_tile_mean(vec2<u32>(gx, gy), sum, window, inv);
}

@compute @workgroup_size(16, 16)
fn slideBoxTiledBlocks(
  @builtin(workgroup_id) group: vec3<u32>,
  @builtin(local_invocation_id) local_id: vec3<u32>,
) {
  let u0 = u(0u);
  let u9 = u(9u);
  let horizontal = u9.y < 0.5;
  let width = u32(u0.z);
  let height = u32(u0.w);
  let radius = i32(u9.x);
  if (radius <= 0 || radius > TILED_MAX_RADIUS || width == 0u || height == 0u) {
    return;
  }

  loadSlideTile(group, local_id);
  let lx = local_id.x;
  let ly = local_id.y;
  let apron_len = u32(16 + 2 * radius);
  let flat = ly * 16u + lx;
  let blocks = apron_len / 16u;
  if (flat < 128u && flat % 8u < blocks) {
    let block_line = flat / 8u;
    let block_index = flat % 8u;
    let block_start = block_index * 16u;
    var block_sum = vec2<u32>(0u);
    for (var k = 0u; k < 16u; k = k + 1u) {
      block_sum = block_sum + paired_bytes(shared_rgba8[block_line * TILED_STRIDE + block_start + k]);
    }
    shared_block_sums[flat] = block_sum;
  }
  workgroupBarrier();

  let gx = group.x * 16u + lx;
  let gy = group.y * 16u + ly;
  if (gx >= width || gy >= height) {
    return;
  }

  let my_line_slot = select(lx, ly, horizontal);
  let my_var_offset = select(ly, lx, horizontal);
  let line_base = my_line_slot * TILED_STRIDE;
  let window = u32(radius * 2 + 1);
  let inv = 1.0 / f32(window);
  var sum = vec2<u32>(0u);
  let start = my_var_offset;
  let end = start + window;
  let first_full = (start + 15u) / 16u;
  let end_full = end / 16u;
  let head_end = min(end, first_full * 16u);
  for (var k = start; k < head_end; k = k + 1u) {
    sum = sum + paired_bytes(shared_rgba8[line_base + k]);
  }
  for (var b = first_full; b < end_full; b = b + 1u) {
    sum = sum + shared_block_sums[my_line_slot * 8u + b];
  }
  let tail_start = max(head_end, end_full * 16u);
  for (var k = tail_start; k < end; k = k + 1u) {
    sum = sum + paired_bytes(shared_rgba8[line_base + k]);
  }
  store_tile_mean(vec2<u32>(gx, gy), sum, window, inv);
}
