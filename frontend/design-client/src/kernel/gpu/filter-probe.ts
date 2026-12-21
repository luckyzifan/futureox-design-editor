// Test harness: execute the production helpers, not a copied shader model.
import wgsl from '../../../../../design-studio/crates/design-gpu-packet/shaders/sampling.wgsl?raw'
import glsl from './sampling.glsl?raw'
import corpus from '../../../../../testing/fixtures/design/filter-vectors.json'
import filterWgsl from '../../../../../design-studio/crates/design-gpu-packet/shaders/rational-filter.wgsl?raw'
import filterGlsl from './rational-filter.glsl?raw'
import { rational_tent_kernel_rgba, rational_box_kernel_rgba } from '../../generated/design-kernel/design_kernel'
import { ensureKernelLayoutEngine } from '../picking'
import { runDualGpuProbe } from './probe-harness'

type Failure = { index: number; input: (typeof corpus.cases)[number]; actual: number }
function compare(values: Uint32Array) {
  const failures: Failure[] = []
  if (values.length < corpus.cases.length) throw new Error('Incomplete filter readback')
  for (const [index, input] of corpus.cases.entries())
    if (values[index] !== input.expected) failures.push({ index, input, actual: values[index] })
  return {
    checks: corpus.cases.length,
    failures: failures.length,
    examples: failures.slice(0, 16),
  }
}

export async function checkFilter() {
  const rows = corpus.cases
  await ensureKernelLayoutEngine()
  const words = new Array<number>(rows.length * 4).fill(0)
  for (const [index, row] of rows.entries()) {
    const bits = new DataView(new ArrayBuffer(8))
    bits.setBigUint64(0, BigInt('0x' + row.radiusBits), true)
    const bytes = row.kind === 'box' ? rational_box_kernel_rgba(bits.getFloat64(0, true)) : rational_tent_kernel_rgba(bits.getFloat64(0, true))
    const packet = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    words[index * 4] = words.length
    for (let i = 0; i < bytes.length; i += 4) words.push(packet.getUint32(i, true))
    words[index * 4 + 1] = words.length
    words[index * 4 + 2] = (row.values.length - 1) / 2
    words.push(...row.values)
  }
  const input = new Uint32Array(words)
  const wgslCode =
    wgsl.slice(0, wgsl.indexOf('fn bsParts')) +
    `
@group(0) @binding(0) var<storage,read> inputs:array<u32>;
@group(0) @binding(1) var<storage,read_write> outputs:array<u32>;
var<private> caseIndex:u32;
fn rfLoad(index:u32)->u32{return inputs[inputs[caseIndex*4u]+index];}
fn rfDimensions()->vec2<u32>{return vec2<u32>(1u,1u);}
fn rfPoint(index:u32,dimensions:vec2<u32>)->vec2<i32>{return vec2<i32>(i32(index),0);}
fn rfNextPoint(point:vec2<i32>,dimensions:vec2<u32>)->vec2<i32>{return point+vec2<i32>(1,0);}
fn rfLoadPoint(point:vec2<i32>)->u32{return inputs[inputs[caseIndex*4u]+u32(point.x)];}
fn rfLoadAt(index:u32,dimensions:vec2<u32>)->u32{return inputs[inputs[caseIndex*4u]+index];}
fn rfSource(p:vec2<f32>)->vec4<f32>{let index=u32(i32(p.x)+i32(inputs[caseIndex*4u+2u]));return vec4<f32>(bitcast<f32>(inputs[inputs[caseIndex*4u+1u]+index]));}
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id:vec3<u32>){
 if(id.x>=arrayLength(&outputs)){return;}caseIndex=id.x;
 outputs[id.x]=bitcast<u32>(rfChannel(vec2<f32>(0),vec2<f32>(1,0),0u));
}` +
    filterWgsl.slice(filterWgsl.indexOf('fn rfChannel'))
  const glslCode =
    `#version 300 es
precision highp float;precision highp int;
uniform highp usampler2D inputs;
layout(location=0) out highp uvec4 result;
uint caseIndex;
uint word(uint i){uint texel=i/4u;return texelFetch(inputs,ivec2(int(texel%256u),int(texel/256u)),0)[i%4u];}
uint rfLoad(uint i){return word(word(caseIndex*4u)+i);}
uvec2 rfDimensions(){return uvec2(1u,1u);}
ivec2 rfPoint(uint index,uvec2 dimensions){return ivec2(int(index),0);}
ivec2 rfNextPoint(ivec2 point,uvec2 dimensions){return point+ivec2(1,0);}
uint rfLoadPoint(ivec2 point){return word(word(caseIndex*4u)+uint(point.x));}
uint rfLoadAt(uint index,uvec2 dimensions){return word(word(caseIndex*4u)+index);}
vec4 rfSource(vec2 p){uint index=uint(int(p.x)+int(word(caseIndex*4u+2u)));return vec4(uintBitsToFloat(word(word(caseIndex*4u+1u)+index)));}
` +
    glsl.slice(0, glsl.indexOf('uvec3 bsParts')) +
    filterGlsl.slice(0, filterGlsl.indexOf('uint rfLoad')) +
    filterGlsl.slice(filterGlsl.indexOf('float rfChannel')) +
    `
void main(){caseIndex=uint(int(gl_FragCoord.y)*256+int(gl_FragCoord.x));if(caseIndex>=${rows.length}u){result=uvec4(0);return;}
result=uvec4(floatBitsToUint(rfChannel(vec2(0),vec2(1,0),0u)),0u,0u,0u);}`
  return runDualGpuProbe({
    label: 'Rational filter',
    rowCount: rows.length,
    input,
    wgslCode,
    glslCode,
    compareWebgpu: compare,
    compareWebgl2: (readback) => compare(readback.filter((_, i) => i % 4 === 0)),
  })
}
