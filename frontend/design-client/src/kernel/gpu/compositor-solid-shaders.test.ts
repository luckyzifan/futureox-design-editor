import { afterEach, expect, test, vi } from 'vitest'
import { analyticSolidBatchWgsl } from './compositor-solid-shaders'

afterEach(() => vi.unstubAllEnvs())

test('viewport solids WGSL is injected by default and removed only by the exact zero kill switch', () => {
  vi.unstubAllEnvs()
  const enabled = analyticSolidBatchWgsl(true, false)
  expect(enabled).toContain('fn viewportSolid(')
  expect(enabled).toContain('if(u(9).w>1.5){return viewportSolid(p,vec2<u32>(position.xy),base);}')

  vi.stubEnv('VITE_DESIGN_VIEWPORT_SOLIDS', '0')
  const disabled = analyticSolidBatchWgsl(true, false)
  expect(disabled).not.toContain('fn viewportSolid(')
  expect(disabled).not.toContain('return viewportSolid(')

  for (const value of ['1', 'true', '']) {
    vi.stubEnv('VITE_DESIGN_VIEWPORT_SOLIDS', value)
    expect(analyticSolidBatchWgsl(true, false)).toContain('fn viewportSolid(')
  }
})
