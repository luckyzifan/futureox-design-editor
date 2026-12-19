import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, test } from 'vitest'

// One exact hoist removed work whose result every following branch overwrote.
// This source pin keeps WGSL and its GLSL twin from drifting back or apart.
// It states structure only; pixel equality belongs to the real-GPU gates.
const gpu = path.dirname(fileURLToPath(import.meta.url))
const wgsl = readFileSync(path.resolve(gpu, '../../../../../design-studio/crates/design-gpu-packet/shaders/vector.wgsl'), 'utf8')
const glsl = readFileSync(path.join(gpu, 'vector.glsl'), 'utf8')

function body(source: string, start: string, end: string) {
  const at = source.indexOf(start)
  expect(at, start).toBeGreaterThanOrEqual(0)
  const stop = source.indexOf(end, at)
  expect(stop, end).toBeGreaterThan(at)
  return source.slice(at, stop)
}
const count = (text: string, part: string) => text.split(part).length - 1

test('hue, saturation, color and luminosity blends evaluate the per-channel blend only for the other modes', () => {
  for (const [source, open, close, guarded] of [
    [wgsl, 'fn blendRN(', 'fn fixedLinear(', 'if(mode<12||mode>15){components=vec3<f32>(channelRN('],
    [glsl, '\nvec4 blendRN(vec4 b,vec4 s,int mode){', 'float fixedLinear(', 'if(mode<12||mode>15){components=vec3(channelRN('],
  ] as const) {
    const blend = body(source, open, close)
    // The only three evaluations sit behind the guard.
    expect(count(blend, 'channelRN(')).toBe(3)
    const guard = blend.indexOf(guarded)
    expect(guard).toBeGreaterThan(0)
    expect(guard).toBeLessThan(blend.indexOf('minBound'))
    // Each replaced mode still assigns every component before the alpha math.
    const tail = blend.slice(blend.indexOf('minBound'))
    for (const mode of [12, 13, 14, 15]) expect(tail).toContain(`if(mode==${mode}){components=`)
    expect(count(tail, 'components=')).toBe(4)
  }
})
