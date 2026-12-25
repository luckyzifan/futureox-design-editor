import { expect, test } from 'vitest'
import { readFileSync } from 'node:fs'

const shaderRoot = new URL('../../../../../design-studio/crates/design-gpu-packet/shaders/', import.meta.url)
const wgsl = readFileSync(new URL('vector.wgsl', shaderRoot), 'utf8')
const glsl = readFileSync(new URL('./vector.glsl', import.meta.url), 'utf8')

function body(source: string, name: string) {
  const at = source.search(new RegExp(`\\b${name}\\s*\\(`))
  if (at < 0) throw new Error(`missing ${name}`)
  const open = source.indexOf('{', at)
  let depth = 0
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++
    else if (source[i] === '}' && --depth === 0) return source.slice(open + 1, i)
  }
  throw new Error(`unterminated ${name}`)
}

function linearHit(offsets: number[], t: number, count: number) {
  const limit = Math.min(count, 64)
  let hit = 0
  for (let i = 1; i < 64; i++) {
    if (i >= count) break
    if (t > offsets[i - 1]) hit = i
  }
  return hit >= limit ? limit - 1 : hit
}

function binaryHit(offsets: number[], t: number, count: number) {
  let lo = 0
  let hi = Math.min(count, 64) - 1
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (t > offsets[mid]) lo = mid + 1
    else hi = mid
  }
  return lo
}

test('binary gradient stop selection matches the linear scan for duplicates and unusual counts', () => {
  let seed = 0x13579bdf
  const next = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 0x100000000
  }
  for (let count = 1; count <= 72; count++) {
    for (let trial = 0; trial < 40; trial++) {
      const offsets: number[] = []
      let at = next() * 0.1 - 0.05
      for (let i = 0; i < count; i++) {
        if (next() < 0.2) at += 0
        else at += next() * 0.12
        offsets.push(at)
      }
      const probes = [Number.NaN, -Infinity, Infinity, -1, 0, 1]
      for (const offset of offsets) {
        probes.push(offset, offset - 1e-7, offset + 1e-7)
      }
      for (let i = 0; i < 20; i++) probes.push(offsets[0] + (offsets[count - 1] - offsets[0]) * next())
      for (const t of probes) {
        if (Number.isNaN(t)) {
          expect(binaryHit(offsets, t, count)).toBe(0)
          expect(linearHit(offsets, t, count)).toBe(0)
        } else {
          expect(binaryHit(offsets, t, count), `count=${count} t=${t} offsets=${offsets}`).toBe(
            linearHit(offsets, t, count),
          )
        }
      }
    }
  }
})

test('gradientT and sketchBlurBox only evaluate the exact geometry each selected branch consumes', () => {
  const wgslT = body(wgsl, 'gradientT')
  const glslT = body(glsl, 'gradientT')
  expect(wgslT.indexOf('fixedLinear')).toBeLessThan(wgslT.indexOf('paintUV(q)'))
  expect(glslT.indexOf('fixedLinear')).toBeLessThan(glslT.indexOf('paintUV(q)'))
  expect(wgslT).toContain('else{t=sqrtRN(addRN(mulRN(dx,dx),mulRN(dy,dy)));}')
  expect(glslT).toContain('else t=sqrt(delta.x*delta.x+delta.y*delta.y);')

  const wgslBlur = body(wgsl, 'sketchBlurBox')
  const glslBlur = body(glsl, 'sketchBlurBox')
  expect(wgslBlur).toContain('if(a.w>0.5){position=clamp(sqrtRN(')
  expect(glslBlur).toContain('if(a.w>0.5)position=clamp(sqrt(')
  expect(wgslBlur).not.toContain('select(x,sqrtRN')
  expect(glslBlur).not.toContain('a.w>0.5?sqrt(')
})

test('zoom blur reads the dynamic 64/100-tap Sketch stride and reduction in both backends', () => {
  const wgslZoom = body(wgsl, 'zoomBlurPixel')
  const glslZoom = body(glsl, 'zoomBlurPixel')
  const glslZoomSample = body(glsl, 'zoomSample')
  for (const source of [wgslZoom, glslZoom]) {
    expect(source).toContain('count!=64u&&count!=100u')
    expect(source).toContain('zoomSample(pixel,i,count,')
    expect(source).toContain('count==100u')
  }
  expect(wgslZoom).toContain('vec4<f32>(0.04)')
  expect(glslZoom).toContain('vec4(0.04)')
  expect(glslZoom).toContain('uint count=uint(header.x)')
  expect(glslZoom).not.toContain('min(64u')
  expect(glslZoom).not.toContain('*64u')
  expect(glslZoomSample).toContain('pixel.x*count+tap')
  expect(glslZoomSample).toContain('yBase+pixel.y*count+tap')
  expect(glslZoomSample).not.toContain('64u')
})

test('Sketch progressive Gaussian plates use the linear first-plate ramp in both backends', () => {
  const wgslBlur = body(wgsl, 'sketchBlurBox')
  const glslBlur = body(glsl, 'sketchBlurBox')
  for (const source of [wgslBlur, glslBlur]) {
    expect(source).toContain('lower=hi*(0.7/1.5);')
    expect(source).toContain('(sigma-lower)/(hi-lower)')
    expect(source).not.toContain('hi*0.5')
    expect(source).not.toContain('log2(sigma/lower)')
  }
  expect(glslBlur).toContain('if(lo>0.){\n    float t=clamp(log2(sigma/lo)/log2(hi/lo),0.,1.);\n    return mix(keep,upper,t);\n   }')
})

test('the shader stop lookup uses binary search in both backends', () => {
  expect(wgsl).not.toContain('for(var i=1u;i<64u;i=i+1u){if(i>=count){break;}')
  expect(glsl).not.toContain('for(int i=1;i<64;i++){if(i>=count)break;vec4 l=gradientStop')
  expect(wgsl).toContain('var lo:u32=0u;var hi:u32=min(count,64u)-1u;while(lo<hi)')
  expect(glsl).toContain('int lo=0,hi=min(count,64)-1;while(lo<hi)')
})
