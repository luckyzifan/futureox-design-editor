// Windows minified byte preview only. Convert RGBA8 back to integer bytes
// before the CPU's half-up division. Do not apply to managed or HDR targets.
@group(0) @binding(0) var inputPlane: texture_2d<f32>;
@group(0) @binding(1) var outputPlane: texture_storage_2d<rgba8unorm,write>;
@compute @workgroup_size(8,8)
fn resolve(@builtin(global_invocation_id) id:vec3<u32>) {
 let p = id.xy;
 if(any(p>=textureDimensions(outputPlane))){return;}
 let c = vec4<u32>(round(textureLoad(inputPlane,vec2<i32>(p),0)*255.));
 let n = min(c.rgb,vec3<u32>(c.a))*255u+vec3<u32>(c.a>>1u);
 let rgb = n/vec3<u32>(max(1u,c.a));
 textureStore(outputPlane,vec2<i32>(p),vec4<f32>(vec4<u32>(rgb,c.a))/255.);
}
