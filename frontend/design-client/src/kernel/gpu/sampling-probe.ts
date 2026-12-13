// Test harness: execute the production helpers, not a copied shader model.
import wgsl from '../../../../../design-studio/crates/design-gpu-packet/shaders/sampling.wgsl?raw'
import glsl from './sampling.glsl?raw'
import corpus from '../../../../../testing/fixtures/design/sampling-vectors.json'
import boundedCorpus from '../../../../../testing/fixtures/design/bounded-sampling-vectors.json'
import { runDualGpuProbe } from './probe-harness'

type Failure = { index: number; input: number[]; actual: number; path?: string }
function compare(values: Uint32Array, rows: number[][], stride: number) {
  const failures: Failure[] = []
  let accepted = 0, declined = 0
  if (values.length < rows.length * stride) throw new Error('Incomplete sampling readback')
  for (const [index, input] of rows.entries()) {
    const actual = values[index * stride], bounded = values[index * stride + 1], flag = values[index * stride + 2]
    if (actual !== input[6]) failures.push({ index, input, actual })
    if (flag === 1) accepted++; else declined++
    if (flag > 1 || (flag === 1 && bounded !== input[6])) failures.push({ index, input, actual: bounded, path: 'bounded bits' })
    if (input.length > 7 && flag !== input[7]) failures.push({ index, input, actual: flag, path: 'bounded domain' })
  }
  return {
    checks: rows.length,
    boundedAccepted: accepted,
    boundedDeclined: declined,
    failures: failures.length,
    examples: failures.slice(0, 16),
  }
}

export async function checkSampling() {
  const rows = [...corpus.vectors, ...boundedCorpus.vectors,
    [0x80000000, 0, 0, 0, 0, 0, 0],
    [0x3f800000, 0x7fc01234, 0x7fc05678, 0, 0, 0, 0x7fc01234],
    [0xff800000, 0x7fc01234, 0, 0, 0, 0, 0xff800000],
  ]
  const input = new Uint32Array(rows.flatMap((r) => [...r.slice(0, 6), 0, 0]))
  const wgslCode =
    wgsl +
    `
@group(0) @binding(0) var<storage,read> inputs:array<vec4<u32>>;
@group(0) @binding(1) var<storage,read_write> outputs:array<u32>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id:vec3<u32>){
 if(id.x>=arrayLength(&outputs)/3u){return;}let a=inputs[id.x*2u];let b=inputs[id.x*2u+1u];
 let p=bitcast<vec4<f32>>(a);let k=bitcast<vec2<f32>>(b.xy);
 outputs[id.x*3u]=bitcast<u32>(bsBilinear4(vec4<f32>(p.x),vec4<f32>(p.y),vec4<f32>(p.z),vec4<f32>(p.w),k,19u,9u).x);
 let bounded=bsBounded(p,k.x,k.y);outputs[id.x*3u+1u]=bounded.x;outputs[id.x*3u+2u]=bounded.y;
}`
  const glslCode =
    `#version 300 es
precision highp float;precision highp int;
uniform highp usampler2D inputs;
layout(location=0) out highp uvec4 result;
` +
    glsl +
    `
void main(){int index=(int(gl_FragCoord.y)*256+int(gl_FragCoord.x))*2;
 uvec4 a=texelFetch(inputs,ivec2(index%256,index/256),0),b=texelFetch(inputs,ivec2((index+1)%256,(index+1)/256),0);
 vec4 p=uintBitsToFloat(a);vec2 k=uintBitsToFloat(b.xy);float value=bsBilinear4(vec4(p.x),vec4(p.y),vec4(p.z),vec4(p.w),k,19u,9u).x;
 uvec2 bounded=bsBounded(p,k.x,k.y);result=uvec4(floatBitsToUint(value),bounded,0u);}`
  return runDualGpuProbe({
    label: 'Sampling',
    rowCount: rows.length,
    input,
    wgslCode,
    glslCode,
    webgpuOutputU32PerRow: 3,
    webglInputHeight: (canvasHeight) => canvasHeight * 2,
    compareWebgpu: (values) => compare(values, rows, 3),
    compareWebgl2: (readback) => compare(readback, rows, 4),
  })
}
