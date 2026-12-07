import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'
import vectorWgsl from '../../../../../design-studio/crates/design-kernel/shaders/vector.wgsl?raw'
import samplingWgsl from '../../../../../design-studio/crates/design-kernel/shaders/sampling.wgsl?raw'
import certifiedWgsl from '../../../../../design-studio/crates/design-kernel/shaders/certified-rational.wgsl?raw'
import coverage64Wgsl from '../../../../../design-studio/crates/design-kernel/shaders/coverage64.wgsl?raw'
import vectorGlsl from './vector.glsl?raw'
import { areaShaderWgsl } from './area-shader'
import { canvasBlurRgbaWgsl } from './canvas-blur-filter'
import { exactFilterWgsl } from './exact-filter'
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
    expect(exactManaged).toContain('var<private> cvWords:array<u32,35>;')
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

  test('sampling.wgsl and certified-rational.wgsl eliminate var<private> arrays and hoist hot invariants', () => {
    expect(samplingWgsl).not.toContain('var<private>')
    expect(samplingWgsl).not.toContain('bsCompact[')
    expect(samplingWgsl).toContain('fn bsBilinearUnbounded(')
    expect(samplingWgsl).toContain('fn bsBilinearPrepared(')
    expect(samplingWgsl).toContain('fn bsPositiveBoundedWeights(')
    // Keep bsPositiveBoundedWeights compact (single bsCompactAdd site, no 4x unroll IR bloat).
    const positiveBody = samplingWgsl.slice(
      samplingWgsl.indexOf('fn bsPositiveBoundedWeights('),
      samplingWgsl.indexOf('fn bsPositiveBounded('),
    )
    expect(positiveBody.match(/bsCompactAdd\(/g)).toHaveLength(1)

    expect(certifiedWgsl).not.toContain('var<private>')
    expect(certifiedWgsl).not.toContain('cfLower[')
    expect(certifiedWgsl).not.toContain('cfUpper[')
    expect(certifiedWgsl).not.toContain('cfWork[')
    expect(certifiedWgsl).toContain('fn rfCertifiedDims()->vec2<u32>')
    expect(certifiedWgsl).not.toMatch(/fn cfAdd\([^)]*upper:bool/)

    expect(coverage64Wgsl).not.toContain('var words:array<u32,4>;')
  })

  test('vector shaders hoist gated smp(sourceA/B) once, scan gradient stops once, hoist maskAlpha, and keep Metal #1824 straight-line RGBA', () => {
    const wgslShade = vectorWgsl.slice(vectorWgsl.indexOf('fn shade('))
    const glslShade = vectorGlsl.slice(vectorGlsl.indexOf('vec4 shade('))
    // Neither WGSL nor GLSL may unconditionally sample sourceA before mode dispatch.
    expect(wgslShade.slice(0, wgslShade.indexOf('if(mode==67)'))).not.toContain('let a=smp(sourceA')
    expect(glslShade.slice(0, glslShade.indexOf('if(mode==67)'))).not.toContain('vec4 a=smp(sourceA')
    // Hoisted mode-gated sourceA/sourceB loads prevent duplicate smp() inlining in mode 3/25/28/29.
    expect(wgslShade).toContain('if(mode==3||mode==25||mode==28||mode==29){bDst=smp(sourceB,p,u(2));}')
    expect(glslShade).toContain('if(mode==3||mode==25||mode==28||mode==29)bDst=smp(sourceB,p,u[2]);')
    expect(wgslShade.slice(wgslShade.indexOf('if(u(60).x>0.5)')).match(/smp\(sourceB,p,u\(2\)\)/g)).toBeNull()
    // In vector.glsl, only mode==26 (4-sample rotated backdrop) directly calls smp(sourceB,p,u[2]).
    expect(glslShade.slice(glslShade.indexOf('if(u[60].x>.5)')).match(/smp\(sourceB,p,u\[2\]\)/g)).toHaveLength(1)
    // Gradient stop mixing scans once for last hit and mixes straight-line RGBA once.
    expect(wgslShade).toContain('var hit:u32=0u;')
    expect(glslShade).toContain('int hit=0;')
    // Mode 2/16 loads sourceA mask alpha once.
    expect(wgslShade).toContain('let maskAlpha=at(sourceA,p,u(1)).a;')
    expect(glslShade).toContain('float maskAlpha=at(sourceA,p,u[1]).a;')
    // Straight-line 4-channel output on Metal (#1824) in smallExactBox, while canvasBlurRgba
    // keeps its rare exceptional-channel fallback compact to avoid 8x rfChannel inlining in boxResolve.
    expect(exactFilterWgsl(true, false, false, false, true)).not.toMatch(/for\s*\(\s*var\s+channel\s*=/)
    expect(canvasBlurRgbaWgsl(false)).toContain('for(var channel=0u;channel<4u;channel=channel+1u)')
  })
})
