import vectorWgsl from '../../../../../design-studio/crates/design-gpu-packet/shaders/vector.wgsl?raw'
import vectorGlsl from './vector.glsl?raw'
import coverageWgsl from '../../../../../design-studio/crates/design-gpu-packet/shaders/coverage64.wgsl?raw'
import coverageGlsl from './coverage64.glsl?raw'
import corpus from '../../../../../testing/fixtures/design/coverage-vectors.json'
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

export async function checkCoverage() {
  const rows = corpus.cases
  const input = new Uint32Array(rows.flatMap((r) => r.words))
  const wgslCode = vectorWgsl.slice(0, vectorWgsl.indexOf('fn fixedLinear'))
    + vectorWgsl.slice(vectorWgsl.indexOf('fn scaledPositive64'), vectorWgsl.indexOf('fn paintUV'))
    + coverageWgsl + `
@group(0) @binding(0) var<storage,read> inputs:array<u32>;
@group(0) @binding(1) var<storage,read_write> outputs:array<u32>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id:vec3<u32>){
 if(id.x>=arrayLength(&outputs)){return;}let base=id.x*16u;
 let x=cvWidth(inputs[base+9u],vec2<u32>(inputs[base+1u],inputs[base+2u]),vec2<u32>(inputs[base+3u],inputs[base+4u]));
 var value=cvScaled(x.xy,x.z+3u);
 if(inputs[base]!=0u){let y=cvWidth(inputs[base+10u],vec2<u32>(inputs[base+5u],inputs[base+6u]),vec2<u32>(inputs[base+7u],inputs[base+8u]));value=cvProduct(x,y);}
 outputs[id.x]=bitcast<u32>(value);
}`
  const glslCode = `#version 300 es
precision highp float;precision highp int;
uniform highp usampler2D inputs;
layout(location=0) out highp uvec4 result;
uint word(uint i){uint texel=i/4u;return texelFetch(inputs,ivec2(int(texel%256u),int(texel/256u)),0)[i%4u];}
` + vectorGlsl.slice(vectorGlsl.indexOf('uvec2 wideMultiply'), vectorGlsl.indexOf('float fixedLinear'))
    + vectorGlsl.slice(vectorGlsl.indexOf('float scaledPositive64'), vectorGlsl.indexOf('vec2 paintUV'))
    + coverageGlsl + `
void main(){uint index=uint(int(gl_FragCoord.y)*256+int(gl_FragCoord.x));if(index>=${rows.length}u){result=uvec4(0);return;}uint base=index*16u;
 uvec3 x=cvWidth(word(base+9u),uvec2(word(base+1u),word(base+2u)),uvec2(word(base+3u),word(base+4u)));
 float value=cvScaled(x.xy,x.z+3u);
 if(word(base)!=0u){uvec3 y=cvWidth(word(base+10u),uvec2(word(base+5u),word(base+6u)),uvec2(word(base+7u),word(base+8u)));value=cvProduct(x,y);}
 result=uvec4(floatBitsToUint(value),0u,0u,0u);}`
  return runDualGpuProbe({
    label: 'Coverage64',
    rowCount: rows.length,
    input,
    wgslCode,
    glslCode,
    compareWebgpu: compare,
    compareWebgl2: (readback) => compare(readback.filter((_, i) => i % 4 === 0)),
  })
}
