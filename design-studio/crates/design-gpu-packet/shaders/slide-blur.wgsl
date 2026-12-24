// Integer uniform-box blur. One lane owns one scanline and advances a byte sum,
// matching the mode-22 byte box: round(sample*255), then the exact rounded mean
// of the byte sum via exact_box_mean.
struct Params { values: array<vec4<f32>, 64> }
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var source_tex: texture_2d<f32>;
@group(0) @binding(2) var output_tex: texture_storage_2d<rgba8unorm, write>;

fn u(i: u32) -> vec4<f32> { return params.values[i]; }

// A byte box with odd width d <= 1025 cannot give a half-integer:
// distance to every tie is at least 1/(2d) >= 0.0004878. The sum is
// an exact f32 integer. Even 2.5 ULP reciprocal error, multiplied by
// 255, plus one product rounding is < 0.00010. Preserve the integer
// reference outside this bound for any wider future scanline.
fn exact_box_mean(sum: vec4<u32>, denom: u32, inv: f32) -> vec4<u32> {
  if (denom > 1025u) {
    return (sum + vec4<u32>(denom / 2u)) / vec4<u32>(denom);
  }
  return vec4<u32>(round(vec4<f32>(sum) * inv));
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
// apron once into `var<workgroup>` SRAM (`16 * 128 * 4B` = 8,192 bytes, plus
// 1,152 bytes for padded block sums, safely within WebGPU's 16 KiB minimum
// limit), then compute all 256 output texels in parallel with 0-ULP byte
// parity against `slideBox`. The 128-tap stride is the exact maximum apron
// width; keeping each workgroup array at or below 8 KiB also avoids
// Metal/Naga's >8 KiB single-array threadgroup memory slowdown.
const TILED_MAX_RADIUS: i32 = 56;
const TILED_STRIDE: u32 = 128u;
const TILED_BLOCK_STRIDE: u32 = 9u;

var<workgroup> shared_rgba8: array<u32, 2048>;
var<workgroup> shared_block_sums: array<vec2<u32>, 144>;

// Even 5-bit swizzle (line bit 0 moves to bit 4) keeps both 16-line columns
// and adjacent row pairs conflict-free across the 32 shared-memory banks.
fn tiled_index(line_slot: u32, var_offset: u32) -> u32 {
  return line_slot * TILED_STRIDE + (var_offset ^ ((line_slot & 0xeu) | ((line_slot & 1u) << 4u)));
}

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
  let line_slot = local_id.y;
  let apron_len = u32(16 + 2 * radius);
  let tile_fixed_base = select(group.x * 16u, group.y * 16u, horizontal);
  let tile_var_start = i32(select(group.y * 16u, group.x * 16u, horizontal)) - radius;
  let lines_limit = select(width, height, horizontal);

  // One thread owns one tile line, so line bounds, clamping and the fixed-axis
  // texel are independent of the tap. Striding taps by 16 covers every
  // (line_slot, tap_slot) pair exactly once without runtime div/mod.
  let fixed_clamp_lo = select(clamp_lo.x, clamp_lo.y, horizontal);
  let fixed_clamp_hi = select(clamp_hi.x, clamp_hi.y, horizontal);
  let fixed_src_origin = select(src_origin.x, src_origin.y, horizontal);
  let line = tile_fixed_base + line_slot;
  var fixed_texel = 0;
  var fixed_valid = false;
  if (line < lines_limit) {
    var fixed_q = fixed_origin + (f32(line) + 0.5);
    if (clamp_edges) {
      fixed_q = clamp(fixed_q, fixed_clamp_lo, fixed_clamp_hi);
    }
    fixed_texel = i32(floor(fixed_q - fixed_src_origin));
    fixed_valid = fixed_texel >= 0 && fixed_texel < fixed_limit;
  }
  for (var tap_slot = lx; tap_slot < apron_len; tap_slot = tap_slot + 16u) {
    var packed = 0u;
    if (fixed_valid) {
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
    shared_rgba8[tiled_index(line_slot, tap_slot)] = packed;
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
  let window = u32(radius * 2 + 1);
  let inv = 1.0 / f32(window);
  var sum = vec2<u32>(0u);
  for (var k = 0u; k < window; k = k + 1u) {
    sum = sum + paired_bytes(shared_rgba8[tiled_index(my_line_slot, my_var_offset + k)]);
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
      block_sum = block_sum + paired_bytes(shared_rgba8[tiled_index(block_line, block_start + k)]);
    }
    shared_block_sums[block_line * TILED_BLOCK_STRIDE + block_index] = block_sum;
  }
  workgroupBarrier();

  let gx = group.x * 16u + lx;
  let gy = group.y * 16u + ly;
  if (gx >= width || gy >= height) {
    return;
  }

  let my_line_slot = select(lx, ly, horizontal);
  let my_var_offset = select(ly, lx, horizontal);
  let window = u32(radius * 2 + 1);
  let inv = 1.0 / f32(window);
  var sum = vec2<u32>(0u);
  let start = my_var_offset;
  let end = start + window;
  let first_full = (start + 15u) / 16u;
  let end_full = end / 16u;
  let head_end = min(end, first_full * 16u);
  for (var k = start; k < head_end; k = k + 1u) {
    sum = sum + paired_bytes(shared_rgba8[tiled_index(my_line_slot, k)]);
  }
  for (var b = first_full; b < end_full; b = b + 1u) {
    sum = sum + shared_block_sums[my_line_slot * TILED_BLOCK_STRIDE + b];
  }
  let tail_start = max(head_end, end_full * 16u);
  for (var k = tail_start; k < end; k = k + 1u) {
    sum = sum + paired_bytes(shared_rgba8[tiled_index(my_line_slot, k)]);
  }
  store_tile_mean(vec2<u32>(gx, gy), sum, window, inv);
}

// O(1)-query prefix-sum tiled box blur (`radius <= 56`, apron_len <= 128).
// Uses two 8 KiB workgroup arrays (`16 * 128 * 4B` each = 16 KiB total,
// strictly within WebGPU's 16 KiB minimum and Metal's 8 KiB single-array
// sweet spot). Max packed prefix sum is `128 * 255 = 32,640 < 65,535`, so
// R/B and G/A accumulate and subtract in parallel 16-bit lanes with zero
// cross-lane carry or borrow, matching `slideBox` bit-for-bit.
var<workgroup> shared_prefix_rb: array<u32, 2048>;
var<workgroup> shared_prefix_ga: array<u32, 2048>;

@compute @workgroup_size(16, 16)
fn slideBoxTiledPrefix(
  @builtin(workgroup_id) group: vec3<u32>,
  @builtin(local_invocation_id) local_id: vec3<u32>,
) {
  let u0 = u(0u);
  let u1 = u(1u);
  let u9 = u(9u);
  let horizontal = u9.y < 0.5;
  let origin = u0.xy;
  let width = u32(u0.z);
  let height = u32(u0.w);
  let radius = i32(u9.x);
  if (radius <= 0 || radius > TILED_MAX_RADIUS || width == 0u || height == 0u) {
    return;
  }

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
  let apron_len = u32(16 + 2 * radius);
  let tile_fixed_base = select(group.x * 16u, group.y * 16u, horizontal);
  let tile_var_start = i32(select(group.y * 16u, group.x * 16u, horizontal)) - radius;
  let lines_limit = select(width, height, horizontal);
  let fixed_clamp_lo = select(clamp_lo.x, clamp_lo.y, horizontal);
  let fixed_clamp_hi = select(clamp_hi.x, clamp_hi.y, horizontal);
  let fixed_src_origin = select(src_origin.x, src_origin.y, horizontal);

  // Coalesced 2D loads: horizontal scans vary X across lx; vertical scans vary
  // line (X) across lx so adjacent lanes always fetch adjacent X texels.
  let load_line = select(lx, ly, horizontal);
  let load_tap_start = select(ly, lx, horizontal);
  let line = tile_fixed_base + load_line;
  var fixed_texel = 0;
  var fixed_valid = false;
  if (line < lines_limit) {
    var fixed_q = fixed_origin + (f32(line) + 0.5);
    if (clamp_edges) {
      fixed_q = clamp(fixed_q, fixed_clamp_lo, fixed_clamp_hi);
    }
    fixed_texel = i32(floor(fixed_q - fixed_src_origin));
    fixed_valid = fixed_texel >= 0 && fixed_texel < fixed_limit;
  }
  let load_row = load_line * TILED_STRIDE;
  for (var tap_slot = load_tap_start; tap_slot < apron_len; tap_slot = tap_slot + 16u) {
    var rb = 0u;
    var ga = 0u;
    if (fixed_valid) {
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
      rb = (rgba.x & 255u) | ((rgba.z & 255u) << 16u);
      ga = (rgba.y & 255u) | ((rgba.w & 255u) << 16u);
    }
    shared_prefix_rb[load_row + tap_slot] = rb;
    shared_prefix_ga[load_row + tap_slot] = ga;
  }
  workgroupBarrier();

  // Phase 1: 16 threads per line scan disjoint 8-tap sub-chunks locally.
  let scan_row = ly * TILED_STRIDE;
  let chunk_base = lx * 8u;
  if (chunk_base < apron_len) {
    let chunk_end = min(chunk_base + 8u, apron_len);
    var acc_rb = 0u;
    var acc_ga = 0u;
    for (var k = chunk_base; k < chunk_end; k = k + 1u) {
      acc_rb = acc_rb + shared_prefix_rb[scan_row + k];
      acc_ga = acc_ga + shared_prefix_ga[scan_row + k];
      shared_prefix_rb[scan_row + k] = acc_rb;
      shared_prefix_ga[scan_row + k] = acc_ga;
    }
  }
  workgroupBarrier();

  // Phase 2a: sum preceding chunk totals into private registers before writes.
  var base_rb = 0u;
  var base_ga = 0u;
  if (chunk_base < apron_len && lx > 0u) {
    for (var b = 0u; b < lx; b = b + 1u) {
      let tail = b * 8u + 7u;
      base_rb = base_rb + shared_prefix_rb[scan_row + tail];
      base_ga = base_ga + shared_prefix_ga[scan_row + tail];
    }
  }
  workgroupBarrier();

  // Phase 2b: finalize full inclusive prefix sums across each disjoint chunk.
  if (chunk_base < apron_len && lx > 0u) {
    let chunk_end = min(chunk_base + 8u, apron_len);
    for (var k = chunk_base; k < chunk_end; k = k + 1u) {
      shared_prefix_rb[scan_row + k] = shared_prefix_rb[scan_row + k] + base_rb;
      shared_prefix_ga[scan_row + k] = shared_prefix_ga[scan_row + k] + base_ga;
    }
  }
  workgroupBarrier();

  let gx = group.x * 16u + lx;
  let gy = group.y * 16u + ly;
  if (gx >= width || gy >= height) {
    return;
  }

  let my_line_slot = select(lx, ly, horizontal);
  let my_var_offset = select(ly, lx, horizontal);
  let window = u32(radius * 2 + 1);
  let inv = 1.0 / f32(window);
  let out_row = my_line_slot * TILED_STRIDE;
  let end_idx = out_row + my_var_offset + window - 1u;
  var sum = vec2<u32>(shared_prefix_rb[end_idx], shared_prefix_ga[end_idx]);
  if (my_var_offset > 0u) {
    let prev_idx = out_row + my_var_offset - 1u;
    sum = sum - vec2<u32>(shared_prefix_rb[prev_idx], shared_prefix_ga[prev_idx]);
  }
  store_tile_mean(vec2<u32>(gx, gy), sum, window, inv);
}
