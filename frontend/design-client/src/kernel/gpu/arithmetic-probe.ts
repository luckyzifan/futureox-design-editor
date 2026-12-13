// Test harness: execute the production helpers, not a copied shader model.
import wgsl from '../../../../../design-studio/crates/design-gpu-packet/shaders/vector.wgsl?raw'
import glsl from './vector.glsl?raw'
import corpus from '../../../../../testing/fixtures/design/arithmetic-vectors.json'
import { runDualGpuProbe } from './probe-harness'

type Failure = { index: number; input: number[]; actual: number }
function compare(values: Uint32Array) {
  const failures: Failure[] = []
  if (values.length < corpus.vectors.length) throw new Error('Incomplete arithmetic readback')
  for (const [index, input] of corpus.vectors.entries())
    if (values[index] !== input[4]) failures.push({ index, input, actual: values[index] })
  return {
    checks: corpus.vectors.length,
    failures: failures.length,
    examples: failures.slice(0, 16),
  }
}
function helpers(source: string, fixed: string, scaled: string, end: string) {
  return (
    source.slice(0, source.indexOf(fixed)) +
    source.slice(source.indexOf(scaled), source.indexOf(end))
  )
}

export async function checkArithmetic() {
  const rows = corpus.vectors
  const input = new Uint32Array(rows.flatMap((r) => r.slice(0, 4)))
  const wgslCode =
    helpers(wgsl, 'fn fixedLinear', 'fn scaledPositive64', 'fn paintUV') +
    wgsl.slice(wgsl.indexOf('fn tentWeight'), wgsl.indexOf('fn blurAt')) +
    wgsl.slice(wgsl.indexOf('fn matPower5'), wgsl.indexOf('fn materialSample')) +
    `
@group(0) @binding(0) var<storage,read> inputs:array<vec4<u32>>;
@group(0) @binding(1) var<storage,read_write> outputs:array<u32>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id:vec3<u32>){
 if(id.x>=arrayLength(&inputs)){return;}let v=inputs[id.x];var result=0.;
 if(v.x==0u){result=divideRN(bitcast<f32>(v.y),bitcast<f32>(v.z));}
 else if(v.x==1u){result=colourMix(f32(v.y),f32(v.z),bitcast<f32>(v.w));}
 else if(v.x==2u){result=scaledPositive64(v.yz,v.w);}
 else if(v.x==3u){result=addRN(bitcast<f32>(v.y),bitcast<f32>(v.z));}
 else if(v.x==4u){result=mulRN(bitcast<f32>(v.y),bitcast<f32>(v.z));}
 else if(v.x==5u){result=sqrtRN(bitcast<f32>(v.y));}
 else if(v.x==7u){result=materialRoot5(bitcast<f32>(v.y));}
 else if(v.x==8u){result=positiveFmaRN(bitcast<f32>(v.y),bitcast<f32>(v.z),bitcast<f32>(v.w));}
 else if(v.x==9u){result=constantColorBlendRN(bitcast<f32>(v.y),bitcast<f32>(v.z),bitcast<f32>(v.w));}
 else if(v.x==10u){result=fmaRN(bitcast<f32>(v.y),bitcast<f32>(v.z),bitcast<f32>(v.w));}
 else{result=tentWeight(bitcast<f32>(v.y),f32(v.z));}outputs[id.x]=bitcast<u32>(result);
}`
  const source = glsl.slice(glsl.indexOf('uvec2 wideMultiply'))
  const glslCode =
    `#version 300 es
precision highp float;precision highp int;
uniform highp usampler2D inputs;
layout(location=0) out highp uvec4 result;
` +
    helpers(source, 'float fixedLinear', 'float scaledPositive64', 'vec2 paintUV') +
    glsl.slice(glsl.indexOf('float tentWeight'), glsl.indexOf('vec4 blurAt')) +
    'uint materialSelect(uint a,uint b,bool s){return s?b:a;}' +
    glsl.slice(glsl.indexOf('uvec4 matPower5'), glsl.indexOf('vec4 materialSample')) +
    `
void main(){uvec4 v=texelFetch(inputs,ivec2(gl_FragCoord.xy),0);float value;
 if(v.x==0u)value=divideRN(uintBitsToFloat(v.y),uintBitsToFloat(v.z));
 else if(v.x==1u)value=colourMix(float(v.y),float(v.z),uintBitsToFloat(v.w));
 else if(v.x==2u)value=scaledPositive64(v.yz,v.w);
 else if(v.x==3u)value=addRN(uintBitsToFloat(v.y),uintBitsToFloat(v.z));
 else if(v.x==4u)value=mulRN(uintBitsToFloat(v.y),uintBitsToFloat(v.z));
 else if(v.x==5u)value=sqrtRN(uintBitsToFloat(v.y));
 else if(v.x==7u)value=materialRoot5(uintBitsToFloat(v.y));
 else if(v.x==8u)value=positiveFmaRN(uintBitsToFloat(v.y),uintBitsToFloat(v.z),uintBitsToFloat(v.w));
 else if(v.x==9u)value=constantColorBlendRN(uintBitsToFloat(v.y),uintBitsToFloat(v.z),uintBitsToFloat(v.w));
 else if(v.x==10u)value=fmaRN(uintBitsToFloat(v.y),uintBitsToFloat(v.z),uintBitsToFloat(v.w));
 else value=tentWeight(uintBitsToFloat(v.y),float(v.z));result=uvec4(floatBitsToUint(value),0,0,0);}`
  return runDualGpuProbe({
    label: 'Arithmetic',
    rowCount: rows.length,
    input,
    wgslCode,
    glslCode,
    webglInputHeight: (canvasHeight) => canvasHeight,
    compareWebgpu: compare,
    compareWebgl2: (readback) => compare(readback.filter((_, i) => i % 4 === 0)),
  })
}
