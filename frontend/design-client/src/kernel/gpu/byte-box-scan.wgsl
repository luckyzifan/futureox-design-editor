// Matches vector.wgsl's byte mode 22, policy 2.
// - `boxScanTiled` / `boxScanTiledBlocks` (`radius <= 56`): 16x16 shared-memory
//   coalesced load + packed 16-bit paired-channel sums + exact reciprocal mean
//   (0-ULP identical to integer rounding for odd windows <= 1025).
// - `boxScan` (`radius > 56`, up to 512): sliding 32-pixel scanline window
//   using the same exact reciprocal mean helper instead of per-pixel u32 divide.
struct Parameters { values: array<vec4<f32>, 64> }
@group(0) @binding(0) var<uniform> params: Parameters;
@group(0) @binding(1) var source: texture_2d<f32>;
@group(0) @binding(2) var outputImage: texture_storage_2d<rgba8unorm, write>;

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

fn pixel(pos: i32, line: i32, horizontal: bool) -> vec2<i32> {
  return select(vec2<i32>(line, pos), vec2<i32>(pos, line), horizontal);
}

fn tap(pos: i32, line: i32, length: i32, horizontal: bool, extend: bool) -> vec4<u32> {
  if (!extend && (pos < 0 || pos >= length)) { return vec4<u32>(0); }
  let coord = pixel(clamp(pos, 0, length - 1), line, horizontal);
  return vec4<u32>(round(textureLoad(source, coord, 0) * 255.0));
}

// Odd window d <= 1025 has distance >= 1/(2d) >= 0.0004878 to every half-tie,
// so multiplying the exact f32 integer sum by `1.0 / f32(d)` and rounding to
// nearest matches `(sum + d / 2) / d` with 0-ULP error even under 2.5 ULP rcp.
fn exact_box_mean(sum: vec4<u32>, denom: u32, inv: f32) -> vec4<u32> {
  if (denom > 1025u) {
    return (sum + vec4<u32>(denom / 2u)) / vec4<u32>(denom);
  }
  return vec4<u32>(round(vec4<f32>(sum) * inv));
}

fn pack_rgba8_u32(v: vec4<u32>) -> u32 {
  return (v.x & 255u) | ((v.y & 255u) << 8u) | ((v.z & 255u) << 16u) | ((v.w & 255u) << 24u);
}

// Pair R/B and G/A in disjoint 16-bit lanes. For radius <= 56 at most 113
// samples contribute, so each lane stays <= 113 * 255 = 28,815 < 65,535.
fn paired_bytes(p: u32) -> vec2<u32> {
  return vec2<u32>(p, p >> 8u) & vec2<u32>(0x00ff00ffu);
}

fn store_tile_mean(at: vec2<u32>, sum: vec2<u32>, window: u32, inv: f32) {
  let rgba = vec4<u32>(sum & vec2<u32>(65535u), sum >> vec2<u32>(16u));
  let mean = exact_box_mean(rgba, window, inv);
  textureStore(outputImage, at, vec4<f32>(mean) / 255.0);
}

fn loadBoxTile(group: vec3<u32>, local_id: vec3<u32>) {
  let options = params.values[9];
  let horizontal = options.y == 0.0;
  let extend = options.z == 1.0;
  let radius = i32(options.x);
  let size = vec2<i32>(textureDimensions(source));
  let length = select(size.y, size.x, horizontal);
  let lines_limit = u32(select(size.x, size.y, horizontal));
  let apron_len = u32(16 + 2 * radius);
  let tile_fixed_base = select(group.x * 16u, group.y * 16u, horizontal);
  let tile_var_start = i32(select(group.y * 16u, group.x * 16u, horizontal)) - radius;
  let line_slot = local_id.y;
  let line = tile_fixed_base + line_slot;
  let line_valid = line < lines_limit;
  for (var tap_slot = local_id.x; tap_slot < apron_len; tap_slot = tap_slot + 16u) {
    var packed = 0u;
    if (line_valid) {
      let pos = tile_var_start + i32(tap_slot);
      packed = pack_rgba8_u32(tap(pos, i32(line), length, horizontal, extend));
    }
    shared_rgba8[tiled_index(line_slot, tap_slot)] = packed;
  }

  workgroupBarrier();
}

@compute @workgroup_size(16, 16)
fn boxScanTiled(
  @builtin(workgroup_id) group: vec3<u32>,
  @builtin(local_invocation_id) local_id: vec3<u32>,
) {
  let options = params.values[9];
  let horizontal = options.y == 0.0;
  let radius = i32(options.x);
  let size = textureDimensions(source);
  if (radius <= 0 || radius > TILED_MAX_RADIUS || size.x == 0u || size.y == 0u) {
    return;
  }

  loadBoxTile(group, local_id);
  let gx = group.x * 16u + local_id.x;
  let gy = group.y * 16u + local_id.y;
  if (gx >= size.x || gy >= size.y) {
    return;
  }

  let my_line_slot = select(local_id.x, local_id.y, horizontal);
  let my_var_offset = select(local_id.y, local_id.x, horizontal);
  let window = u32(radius * 2 + 1);
  let inv = 1.0 / f32(window);
  var sum = vec2<u32>(0u);
  for (var k = 0u; k < window; k = k + 1u) {
    sum = sum + paired_bytes(shared_rgba8[tiled_index(my_line_slot, my_var_offset + k)]);
  }
  store_tile_mean(vec2<u32>(gx, gy), sum, window, inv);
}

@compute @workgroup_size(16, 16)
fn boxScanTiledBlocks(
  @builtin(workgroup_id) group: vec3<u32>,
  @builtin(local_invocation_id) local_id: vec3<u32>,
) {
  let options = params.values[9];
  let horizontal = options.y == 0.0;
  let radius = i32(options.x);
  let size = textureDimensions(source);
  if (radius <= 0 || radius > TILED_MAX_RADIUS || size.x == 0u || size.y == 0u) {
    return;
  }

  loadBoxTile(group, local_id);
  let apron_len = u32(16 + 2 * radius);
  let flat = local_id.y * 16u + local_id.x;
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

  let gx = group.x * 16u + local_id.x;
  let gy = group.y * 16u + local_id.y;
  if (gx >= size.x || gy >= size.y) {
    return;
  }

  let my_line_slot = select(local_id.x, local_id.y, horizontal);
  let my_var_offset = select(local_id.y, local_id.x, horizontal);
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

@compute @workgroup_size(32)
fn boxScan(@builtin(global_invocation_id) id: vec3<u32>) {
  let options = params.values[9];
  let horizontal = options.y == 0.0;
  let extend = options.z == 1.0;
  let radius = i32(options.x);
  let size = vec2<i32>(textureDimensions(source));
  let length = select(size.y, size.x, horizontal);
  let line = i32(id.x);
  let start = i32(id.y) * 32;
  if (line >= select(size.x, size.y, horizontal) || start >= length) { return; }
  let last = min(start + 32, length);
  let span = u32(2 * radius + 1);
  let inv = 1.0 / f32(span);
  var sum = vec4<u32>(0);
  // Count repeated border taps once. A large blur on a narrow tile used
  // to load a clamped texel hundreds of times for each 32-pixel segment.
  // All products and partial sums fit in u32 (at most 1025 * 255).
  let left = start - radius;
  let right = start + radius + 1;
  let end = min(length, right);
  for (var i = max(0, left); i < end; i++) {
    sum += vec4<u32>(round(textureLoad(source, pixel(i, line, horizontal), 0) * 255.0));
  }
  if (extend && left < 0) {
    sum += tap(0, line, length, horizontal, true) * u32(-left);
  }
  if (extend && right > length) {
    sum += tap(length - 1, line, length, horizontal, true) * u32(right - length);
  }
  for (var pos = start; pos < last; pos++) {
    // With transparent edges a window containing the entire line has
    // no entering or leaving samples until one of its ends is in bounds.
    if (pos != start && (extend || pos > radius || pos + radius < length)) {
      sum -= tap(pos - radius - 1, line, length, horizontal, extend);
      sum += tap(pos + radius, line, length, horizontal, extend);
    }
    let bytes = exact_box_mean(sum, span, inv);
    textureStore(outputImage, pixel(pos, line, horizontal), vec4<f32>(bytes) / 255.0);
  }
}
