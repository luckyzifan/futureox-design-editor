import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'
import vectorWgsl from '../../../../../design-studio/crates/design-gpu-packet/shaders/vector.wgsl?raw'
import { areaProgram, areaShaderWgsl } from './area-shader'
import { analyticSolidBatchWgsl, sampledSolidBatchWgsl } from './compositor-solid-shaders'

describe('shader module isolation and dead-prototype removal', () => {
  test('shared vector compositor excludes solid-batch bindings, coverage64 scratch, and rational-filter scratch', () => {
    for (const symbol of [
      'cvWords',
      'cvWidth',
      'areaCoverage',
      'rfChannel',
      'solidData',
      'solidQuad',
      'solidFragment',
      'solidPlanesFragment',
      'solidAreaCovered',
    ]) {
      expect(vectorWgsl).not.toContain(symbol)
    }
    expect(vectorWgsl).toContain('struct SolidPlanes')
    expect(vectorWgsl).toContain('fn fragmentPlanes(')
  })

  test('sampled solid-batch shader carries zero analytic coverage64 or bilinear scratch arrays', () => {
    for (const managed of [false, true]) {
      const source = sampledSolidBatchWgsl(managed)
      for (const symbol of ['cvWords', 'cvWidth', 'cvProduct', 'cvAxis', 'areaCoverage', 'bsCompact', 'bsBilinear', 'rfChannel'])
        expect(source).not.toContain(symbol)
      for (const entry of ['fn solidQuad(', 'fn solidFragment(', 'fn solidPlanesFragment(', 'fn sampleCoverage('])
        expect(source).toContain(entry)
    }
    expect(sampledSolidBatchWgsl(true)).toContain('coverage_at_C(')
  })

  test('analytic solid-batch shader preserves exact RNE/scalar-coverage contracts and display-math specialization', () => {
    const exactManaged = analyticSolidBatchWgsl(true, false, false, true)
    expect(exactManaged).toContain('fn cvWidth(')
    expect(exactManaged).not.toContain('cvWords')
    expect(exactManaged).toContain('fn analyticSolidFragment(')
    expect(exactManaged).toContain('coverage_at_C(')
    expect(exactManaged).toContain('coverage_integerSample_A(')
    expect(exactManaged).not.toContain('fn shade(')

    const exactIdentities = analyticSolidBatchWgsl(true, false, true, true)
    expect(exactIdentities).toContain('identityA')

    const displayManaged = analyticSolidBatchWgsl(true, true, false, true)
    expect(displayManaged).toContain('fn addRN(a:f32,b:f32)->f32{return a+b;}')
    expect(displayManaged).toContain('fn mulRN(a:f32,b:f32)->f32{return a*b;}')
    expect(displayManaged).toContain('fn divideRN(a:f32,b:f32)->f32 {return a/b;}')
    expect(displayManaged).toContain('fn bsCorner4(a:vec4<f32>,b:vec4<f32>,c:vec4<f32>,d:vec4<f32>)->vec4<f32>{return a;}')

    expect(areaShaderWgsl).toContain('fn sampleCoverage(')
    expect(areaShaderWgsl).toContain('fn areaCoverage(')
  })

  test('Windows area specialization cannot change the full program or its negative control', () => {
    expect(areaProgram(false)).toBe(areaShaderWgsl)
    const compact = areaProgram(true)
    expect(compact).not.toBe(areaShaderWgsl)
    expect(compact).toContain('fn areaFragment(')
    expect(compact).not.toContain('fn cvDifference(')
    expect(areaProgram(true)).toBe(compact)
    expect(areaProgram(false)).toBe(areaShaderWgsl)
  })

  test('unwired broken prototype GPU files stay removed', () => {
    for (const deadFile of [
      './renderer-optimizations.ts',
      './glass-sdf-shader.ts',
      './glass-effect-gpu.ts',
      './stroke-compute.ts',
      './adaptive-budget.ts',
    ]) {
      expect(existsSync(fileURLToPath(new URL(deadFile, import.meta.url)))).toBe(false)
    }
  })
})
