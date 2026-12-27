import { expect, test } from 'vitest'
import wgsl from '../../../../../design-studio/crates/design-gpu-packet/shaders/vector.wgsl?raw'
import glsl from './vector.glsl?raw'
import { windowsByteResolve } from './windows-byte-resolve'
import { windowsFragment } from './windows-glsl'

test.each([['WGSL', wgsl], ['GLSL', glsl]])('Windows %s device resolve caps taps before summation', (_, source) => {
  const raw = 'return figmaQuarterSum(a+b+c+d);'
  const guarded = 'return figmaQuarterSum(min(a,a.wwww)+min(b,b.wwww)+min(c,c.wwww)+min(d,d.wwww));'
  const next = windowsByteResolve(source, true, false)
  expect(next).toContain(guarded)
  expect(next.replace(guarded, raw)).toBe(source)
  expect(windowsByteResolve(source, false, false)).toBe(source)
  expect(windowsByteResolve(source, true, true)).toBe(source)
  expect(() => windowsByteResolve(source.replace(raw, ''), true, false)).toThrow()
  expect(() => windowsByteResolve(source + raw, true, false)).toThrow()
  if (source === glsl) expect(windowsFragment(next)).toContain(guarded)
})
