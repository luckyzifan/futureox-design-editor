import vectorWgsl from '../../../../../design-studio/crates/design-gpu-packet/shaders/vector.wgsl?raw'
import vectorGlsl from './vector.glsl?raw'
import coverageWgsl from '../../../../../design-studio/crates/design-gpu-packet/shaders/coverage64.wgsl?raw'
import coverageGlsl from './coverage64.glsl?raw'
import sampleCoverageWgsl from '../../../../../design-studio/crates/design-gpu-packet/shaders/sample-coverage.wgsl?raw'
import areaWgsl from '../../../../../design-studio/crates/design-gpu-packet/shaders/area.wgsl?raw'
import areaGlsl from './area.glsl?raw'

export const areaCoverageWgsl =
  vectorWgsl.slice(0, vectorWgsl.indexOf('fn fixedLinear')) +
  vectorWgsl.slice(vectorWgsl.indexOf('fn scaledPositive64'), vectorWgsl.indexOf('fn paintUV')) +
  coverageWgsl +
  sampleCoverageWgsl +
  areaWgsl

export const areaShaderWgsl = areaCoverageWgsl + `
struct AreaParams { values:array<vec4<f32>,64> }
@group(0) @binding(0) var<uniform> params:AreaParams;
@group(0) @binding(4) var<storage,read> curves:array<vec4<f32>>;
fn cvFetch(index:u32)->vec4<f32>{return curves[u32(params.values[9].x)+index];}
fn cvSampleIndex()->i32{return i32(params.values[9].z);}
@vertex fn areaQuad(@builtin(vertex_index) i:u32)->@builtin(position) vec4<f32>{let x=f32((i<<1u)&2u);let y=f32((i)&2u);return vec4<f32>(x*2.-1.,1.-y*2.,0.,1.);}
@fragment fn areaFragment(@builtin(position) p:vec4<f32>)->@location(0) vec4<f32>{
 let pixel=vec2<i32>(floor(p.xy))+vec2<i32>(params.values[10].xy);
 if(any(pixel<vec2<i32>(0))||any(pixel>=vec2<i32>(params.values[10].zw))){return vec4<f32>(0);}
 return vec4<f32>(areaCoverage(pixel));
}
`

export const areaShaderGlsl =
  `#version 300 es
precision highp float;precision highp int;
layout(std140) uniform Params {vec4 u[64];};
uniform highp sampler2D sourceCurves;
out vec4 color;
int cvSampleIndex(){return int(u[9].z);}
vec4 cvFetch(uint index){int i=int(uint(u[9].x)+index);ivec2 size=textureSize(sourceCurves,0);return texelFetch(sourceCurves,ivec2(i%size.x,i/size.x),0);}
` +
  vectorGlsl.slice(
    vectorGlsl.indexOf('uvec2 wideMultiply'),
    vectorGlsl.indexOf('float fixedLinear'),
  ) +
  vectorGlsl.slice(
    vectorGlsl.indexOf('float scaledPositive64'),
    vectorGlsl.indexOf('vec2 paintUV'),
  ) +
  coverageGlsl +
  areaGlsl +
  `void main(){
 ivec2 pixel=ivec2(floor(gl_FragCoord.xy))+ivec2(u[10].xy);
 if(pixel.x<0||pixel.y<0||pixel.x>=int(u[10].z)||pixel.y>=int(u[10].w)){color=vec4(0.);return;}
 color=vec4(areaCoverage(pixel));
}`

/** ANGLE lowers the full analytic scanline loop even for the fixed rectangle
 * program. Keep the exact bounds, endpoint words and product from the generator. */
export function rectangleAreaGlsl(integer: boolean) {
  const start = areaShaderGlsl.indexOf('float areaCoverage(ivec2 pixel){')
  const samples = areaShaderGlsl.indexOf('if(header.x==3.', start)
  const rect = areaShaderGlsl.indexOf('if(header.x==1.){', samples)
  const end = areaShaderGlsl.indexOf('return cvProduct(x,y);', rect)
  const main = areaShaderGlsl.indexOf('void main()', end)
  if (start < 0 || samples <= start || rect <= samples || end <= rect || main <= end)
    throw Error('Unexpected area coverage shader')
  const coverage = integer ? `
    vec4 xr=cvFetch(1u);vec4 yr=cvFetch(2u);
    return pixel.x>=int(xr.x)&&pixel.x<int(xr.y)&&pixel.y>=int(yr.x)&&pixel.y<int(yr.y)?1.:0.;`
    : areaShaderGlsl.slice(rect + 'if(header.x==1.){'.length, end + 'return cvProduct(x,y);'.length)
  return areaShaderGlsl.slice(0, samples) + coverage + '\n}\n' + areaShaderGlsl.slice(main)
}
