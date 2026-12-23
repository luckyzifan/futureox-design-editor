import { describe, expect, test } from 'vitest'
import vectorWgsl from '../../../../../design-studio/crates/design-gpu-packet/shaders/vector.wgsl?raw'
import solidBatchWgsl from '../../../../../design-studio/crates/design-gpu-packet/shaders/solid-batch.wgsl?raw'
import byteTentScanWgsl from './byte-tent-prefix-scan.wgsl?raw'
import byteTentResolveWgsl from './byte-tent-prefix-resolve.wgsl?raw'
import byteBoxScanWgsl from './byte-box-scan.wgsl?raw'
import { solidBinningSource } from './solid-bins.wgsl'
import { variableFilterSource } from './variable-filter'
import { imageAdjustWgsl, packImageAdjustUniforms } from './image-adjust-shader'
import { gaussianReductionHardwareLinearWgsl } from './gaussian-reduction'
import { displayFilterWeights, hardwareLinearDisplayFilterWgsl, packLinearDisplayTaps, writeHardwareLinearDisplayTaps } from './display-filter'
import { EXPERIMENTAL_OPT_IN_FLAGS, isOptInFlagEnabled } from '../render-flag-policy'

describe('shader optimizations & regression guards', () => {
  test('byte-box-scan exposes shared-memory tiled entries and exact_box_mean', () => {
    expect(byteBoxScanWgsl).toContain('fn exact_box_mean(')
    expect(byteBoxScanWgsl).toContain('fn boxScanTiled(')
    expect(byteBoxScanWgsl).toContain('fn boxScanTiledBlocks(')
    expect(byteBoxScanWgsl).toContain('const TILED_STRIDE: u32 = 128u;')
    expect(byteBoxScanWgsl).toContain('var<workgroup> shared_rgba8: array<u32, 2048>;')
    expect(byteBoxScanWgsl).toContain('for (var tap_slot = local_id.x; tap_slot < apron_len; tap_slot = tap_slot + 16u) {')
    expect(byteBoxScanWgsl).toContain('paired_bytes(')
  })

  test('byte-tent-prefix uses 4x coarsened Blelloch scan and 1-step btByte', () => {
    expect(byteTentScanWgsl).toContain('block+1024u')
    expect(byteTentScanWgsl).toContain('stride=128u;stride>=1u;stride=stride>>1u')
    expect(byteTentResolveWgsl).not.toContain('bit<8u')
    expect(byteTentResolveWgsl).toContain('4294967296.0')
    expect(byteTentResolveWgsl).toContain('let leftValid=!(center<lf||center<0||lf>=i32(length));')
    expect(byteTentResolveWgsl).toContain('if(leftValid||rightValid){centerPrefix=btPrefix(lineIdx,center,length);}')
  })

  test('solid-bins caches bounds in workgroup SRAM and coalesces indirect atomics', () => {
    for (const indirect of [false, true]) {
      const wgsl = solidBinningSource(indirect)
      expect(wgsl).toContain('var<workgroup> sharedBounds:array<vec4<i32>,64>;')
      expect(wgsl).toContain('sharedBounds[lane]=records[start+lane].bounds;')
      expect(wgsl).toContain('workgroupBarrier();')
      if (indirect) {
        expect(wgsl).toContain('var<workgroup> wgCount:atomic<u32>;')
        expect(wgsl).toContain('wgBase=atomicAdd(&args.instances,n);')
      }
      expect(wgsl).not.toContain('mask[i/32u]')
      expect(wgsl).toContain('let mask=vec2<u32>(mask0,mask1);')
    }
  })

  test('vector/solid-batch share arc culling, 4-plane fused winding, and hardware firstLeadingBit MSB', () => {
    expect(vectorWgsl).toContain('fn figmaMsb32(rawValue:u32)->u32 {\n    return highestBit(rawValue);\n}')
    expect(vectorWgsl).toContain('if(kind==2){\n   let rx=abs(a.z)+abs(b.x);')
    expect(solidBatchWgsl).toContain('fn windingFor4(')
    expect(solidBatchWgsl).toContain('if(kind==2){\n   let rx=abs(a.z)+abs(b.x);')
  })

  test('variable-filter packs rgba8unorm scanlines into u32 SRAM while keeping rgba32float exact', () => {
    const byteSrc = variableFilterSource(vectorWgsl, 'rgba8unorm')
    expect(byteSrc).toContain('var<workgroup> variableLine:array<u32,192>;')
    expect(byteSrc).toContain('pack4x8unorm(')
    expect(byteSrc).toContain('unpack4x8unorm(')
    const floatSrc = variableFilterSource(vectorWgsl, 'rgba32float')
    expect(floatSrc).toContain('var<workgroup> variableLine:array<vec4<f32>,192>;')
    expect(floatSrc).not.toContain('pack4x8unorm(')
  })

  test('interactive GPU image-adjust shader packs uniforms and stays strict host opt-in', () => {
    expect(EXPERIMENTAL_OPT_IN_FLAGS).toContain('VITE_DESIGN_GPU_IMAGE_ADJUST')
    expect(EXPERIMENTAL_OPT_IN_FLAGS).toContain('VITE_DESIGN_HARDWARE_LINEAR_DISPLAY')
    expect(isOptInFlagEnabled({}, 'VITE_DESIGN_GPU_IMAGE_ADJUST')).toBe(false)
    expect(isOptInFlagEnabled({}, 'VITE_DESIGN_HARDWARE_LINEAR_DISPLAY')).toBe(false)
    expect(isOptInFlagEnabled({ VITE_DESIGN_GPU_IMAGE_ADJUST: '1' }, 'VITE_DESIGN_GPU_IMAGE_ADJUST')).toBe(true)

    const uniforms = packImageAdjustUniforms({
      exposure: 0.5, contrast: -0.25, temperature: 0.4, tint: -0.2,
      highlights: 0.3, shadows: -0.1, color: 0.6, highlightShadowThreshold: 0.5,
    }, false)
    expect(uniforms.byteLength).toBe(64)
    expect(uniforms[4]).toBe(1) // contrastNegative
    expect(uniforms[5]).toBeCloseTo(0.75) // contrast + 1
    expect(uniforms[6]).toBeCloseTo(-6) // 30 * tint
    expect(uniforms[7]).toBeCloseTo(12) // 30 * temperature
    expect(uniforms[8]).toBeCloseTo(0.5) // exposure
    expect(uniforms[12]).toBeCloseTo(3) // mBase
    expect(uniforms[13]).toBe(0) // gamma-encoded Display P3 float domain
    expect(packImageAdjustUniforms({
      exposure: 0.5, contrast: -0.25, temperature: 0.4, tint: -0.2,
      highlights: 0.3, shadows: -0.1, color: 0.6, highlightShadowThreshold: 0.5,
    }, true)[13]).toBe(1) // linear working-space float domain

    expect(imageAdjustWgsl('rgba8unorm')).toContain('texture_storage_2d<rgba8unorm, write>')
    expect(imageAdjustWgsl('rgba32float')).toContain('texture_storage_2d<rgba32float, write>')
  })

  test('hardware-linear display filter halves taps while conserving total weight and centroid', () => {
    for (const radius of [2, 6, 15.5, 48]) {
      const weights = displayFilterWeights(radius)
      const packed = packLinearDisplayTaps(weights)
      expect(packed.pairCount).toBeLessThanOrEqual(Math.ceil((weights.length - 1) / 2))
      let origSum = weights[0]
      let origMoment = 0
      for (let i = 1; i < weights.length; i++) {
        origSum += 2 * weights[i]
        origMoment += i * weights[i]
      }
      let packedSum = packed.centerWeight
      let packedMoment = 0
      for (let i = 0; i < packed.pairCount; i++) {
        packedSum += 2 * packed.taps[i * 2 + 1]
        packedMoment += packed.taps[i * 2] * packed.taps[i * 2 + 1]
      }
      expect(packedSum).toBeCloseTo(origSum, 5)
      expect(packedMoment).toBeCloseTo(origMoment, 4)

      const uniforms = new Float32Array(256)
      expect(writeHardwareLinearDisplayTaps(uniforms, radius)).toBe(true)
      expect(uniforms[46]).toBeCloseTo(packed.centerWeight, 6)
      expect(uniforms[47]).toBe(packed.pairCount)
    }
    expect(gaussianReductionHardwareLinearWgsl).toContain('textureSampleLevel(')
    expect(hardwareLinearDisplayFilterWgsl).toContain('textureSampleLevel(')
  })
})
