// Matches vector.wgsl's byte mode 22, policy 2. Each invocation owns
// consecutive outputs on one line. Only the first window needs a full sum.
struct Parameters { values: array<vec4<f32>, 64> }
@group(0) @binding(0) var<uniform> params: Parameters;
@group(0) @binding(1) var source: texture_2d<f32>;
@group(0) @binding(2) var outputImage: texture_storage_2d<rgba8unorm, write>;

fn pixel(pos: i32, line: i32, horizontal: bool) -> vec2<i32> {
  return select(vec2<i32>(line, pos), vec2<i32>(pos, line), horizontal);
}

fn tap(pos: i32, line: i32, length: i32, horizontal: bool, extend: bool) -> vec4<u32> {
  if (!extend && (pos < 0 || pos >= length)) { return vec4<u32>(0); }
  let coord = pixel(clamp(pos, 0, length - 1), line, horizontal);
  return vec4<u32>(round(textureLoad(source, coord, 0) * 255.0));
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
  var sum = vec4<u32>(0);
  for (var i = start - radius; i <= start + radius; i++) {
    sum += tap(i, line, length, horizontal, extend);
  }
  for (var pos = start; pos < last; pos++) {
    if (pos != start) {
      sum -= tap(pos - radius - 1, line, length, horizontal, extend);
      sum += tap(pos + radius, line, length, horizontal, extend);
    }
    let bytes = (sum + vec4<u32>(span / 2u)) / vec4<u32>(span);
    textureStore(outputImage, pixel(pos, line, horizontal), vec4<f32>(bytes) / 255.0);
  }
}
