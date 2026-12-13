// Integer uniform-box blur. One lane owns one scanline and advances a byte sum,
// matching the mode-22 byte box: round(sample*255), then (sum + denom/2) / denom.
struct Params { values: array<vec4<f32>, 64> }
@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var source_tex: texture_2d<f32>;
@group(0) @binding(2) var output_tex: texture_storage_2d<rgba8unorm, write>;

fn u(i: u32) -> vec4<f32> { return params.values[i]; }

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
  let half_denom = vec4<u32>(denom / 2u);
  let denom_vec = vec4<u32>(denom);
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
    let q = (sum + half_denom) / denom_vec;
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
