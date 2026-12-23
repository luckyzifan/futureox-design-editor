import { afterEach, expect, test, vi } from 'vitest'
import { analyticSolidBatchWgsl } from './compositor-solid-shaders'

afterEach(() => vi.unstubAllEnvs())

test('viewport solids WGSL is injected only by an explicit host opt-in', () => {
  vi.unstubAllEnvs()
  vi.stubEnv('VITE_DESIGN_VIEWPORT_SOLIDS', '1')
  const enabled = analyticSolidBatchWgsl(true, false)
  expect(enabled).toContain('fn viewportSolid(')
  expect(enabled).toContain('if(u(9).w>1.5){return viewportSolid(p,vec2<u32>(position.xy),base);}')

  vi.stubEnv('VITE_DESIGN_VIEWPORT_SOLIDS', '0')
  const disabled = analyticSolidBatchWgsl(true, false)
  expect(disabled).not.toContain('fn viewportSolid(')
  expect(disabled).not.toContain('return viewportSolid(')

  for (const value of [undefined, 'true', '']) {
    vi.stubEnv('VITE_DESIGN_VIEWPORT_SOLIDS', value)
    expect(analyticSolidBatchWgsl(true, false)).not.toContain('fn viewportSolid(')
  }
})

test('analytic solid miss path branches instead of eagerly evaluating both texture samples', () => {
  const source = analyticSolidBatchWgsl(true, false)
  expect(source).not.toContain('select(at(sourceA')
  expect(source.match(/if\(!hit\)\{if\(u\(9\)\.z>0\.5\)\{return /g)?.length).toBe(2)
})
