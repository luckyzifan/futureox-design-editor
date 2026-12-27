// ANGLE can emit two dyn_index_vec4_float4_int functions when both uniform
// vectors and local vectors are dynamically indexed. Select just the component
// of the uniform vec4 here, without changing its address or doing arithmetic.
export function windowsFragment(source: string) {
  const lane = 'float uniformLane(vec4 v,int i){return i==0?v.x:i==1?v.y:i==2?v.z:v.w;}'
  return source.replace('precision highp int;', 'precision highp int;\n' + lane)
    .replace(/\bu\[([^\]\n]+)\]\[([^\]\n]+)\]/g, 'uniformLane(u[$1],int($2))')
}

// encode_rectangle_words stores four signed f64 remainders in 16-bit limbs.
// Even one nonzero low bit requires the full analytic product. Padded
// rectangles still have transparent pixels outside the half-open intervals.
export function integerRectangle(words: Float32Array, base: number) {
  if (base < 0 || !Number.isSafeInteger(base) || base + 28 > words.length ||
    words[base] !== 1 || words[base + 1] !== 0) return false
  for (const offset of [4, 8]) {
    const lo = words[base + offset], hi = words[base + offset + 1]
    if (!Number.isInteger(lo) || !Number.isInteger(hi) || lo < 0 || hi <= lo ||
      hi > words[base + (offset === 4 ? 2 : 3)] || hi > 1048576 ||
      words[base + offset + 2] !== 0 || words[base + offset + 3] !== 0) return false
  }
  for (let i = 12; i < 28; i++) if (words[base + i] !== 0) return false
  return true
}

// Pixel centers and the difference of any two origins in this range are
// exactly representable, including the half-pixel. Retain all four samples
// for the original NaN, infinity and signed-zero rules in bsCorner4.
function aligned(u: Float32Array, offset: number) {
  return Number.isInteger(u[offset]) && Number.isInteger(u[offset + 1]) &&
    Math.abs(u[offset]) <= 1048576 && Math.abs(u[offset + 1]) <= 1048576
}
export function fixedGlMode(u: Float32Array) {
  const mode = u[16]
  if (mode === 2 && u[28] === 0 && u[187] === 0) return 2
  if (!aligned(u, 0) || !aligned(u, 4)) return
  if (mode === 0 || (mode === 14 && Number.isInteger(u[3]) && u[3] > 0 && u[3] <= 1048576)) return mode
  if (mode === 3 && u[17] === 0 && aligned(u, 8)) return 3
}

export function fixedGlFragment(source: string, mode: number) {
  const start = source.indexOf('vec4 shade(vec2 p){')
  const end = source.indexOf('vec4 analyticDisplayColor(', start)
  if (start < 0 || end <= start) throw Error('Unexpected compositor shader')
  const origin = 'vec4 corner(sampler2D tex, vec2 p, vec4 r){return bsCorner4(at(tex,p,r),at(tex,p+vec2(1,0),r),at(tex,p+vec2(0,1),r),at(tex,p+vec2(1,1),r));}'
  let body: string
  if (mode === 0 || mode === 14) body = 'return corner(sourceA,p,u[1]);'
  else if (mode === 2) body = `
    vec4 paint=mulRN4(mulRN4(vec4(u[7].yzw,1.),vec4(u[60].y)),vec4(u[8].x));
    return mulRN4(paint,vec4(at(sourceA,p,u[1]).a));`
  else if (mode === 3) body = `
    float opacity=u[4].z;
    if(u[4].w>.5)opacity=mulRN(opacity,at(sourceC,p,u[3]).a);
    vec4 src=mulRN4(corner(sourceA,p,u[1]),vec4(opacity));
    return over(corner(sourceB,p,u[2]),src,0);`
  else throw Error('Unsupported compositor mode')
  return source.slice(0, start) + origin + '\nvec4 shade(vec2 p){' + body + '}\n' + source.slice(end)
}
