@group(0) @binding(0) var src_tex: texture_2d<f32>;

@vertex
fn vs_fullscreen(@builtin(vertex_index) vid: u32) -> @builtin(position) vec4<f32> {
    let x = f32((vid & 1u) << 2u) - 1.0;
    let y = 1.0 - f32((vid & 2u) << 1u);
    return vec4<f32>(x, y, 0.0, 1.0);
}

@fragment
fn fs_passthrough(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
    let c = textureLoad(src_tex, vec2<i32>(i32(pos.x), i32(pos.y)), 0);
    return clamp(c, vec4<f32>(0.0), vec4<f32>(1.0));
}

@fragment
fn fs_premultiply(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
    let c = clamp(textureLoad(src_tex, vec2<i32>(i32(pos.x), i32(pos.y)), 0), vec4<f32>(0.0), vec4<f32>(1.0));
    return vec4<f32>(c.rgb * c.a, c.a);
}

@fragment
fn fs_unpremultiply(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
    let c = clamp(textureLoad(src_tex, vec2<i32>(i32(pos.x), i32(pos.y)), 0), vec4<f32>(0.0), vec4<f32>(1.0));
    if (c.a <= 0.0) {
        return vec4<f32>(0.0, 0.0, 0.0, 0.0);
    }
    if (c.a >= 1.0) {
        return c;
    }
    return vec4<f32>(clamp(c.rgb / c.a, vec3<f32>(0.0), vec3<f32>(1.0)), c.a);
}

// Unmanaged opaque analytic output uses the same half-up quantizer as
// scalar_premul_f32_to_rgba8. Hardware UNORM alone can round ties to even.
// Keep multiply and comparison separate to preserve the f32 byte boundary.
@fragment
fn fs_analytic_sdr(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
    let c = clamp(textureLoad(src_tex, vec2<i32>(pos.xy), 0), vec4<f32>(0.0), vec4<f32>(1.0));
    if (c.a != 1.0) {
        return c;
    }
    let scaled = c.rgb * 255.0;
    let whole = floor(scaled);
    let inc = select(vec3<f32>(0.0), vec3<f32>(1.0), scaled >= whole + vec3<f32>(0.5));
    return vec4<f32>((whole + inc) / 255.0, 1.0);
}
