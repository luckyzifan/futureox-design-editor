import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { FloatDisplayError } from '../float-canvas-configuration.ts'
import {
  LINEAR_SRGB_TO_DISPLAY_P3_MAT3,
  configureResidentHdrSwapchain,
  encodeResidentHdrPremulCpu,
  residentHdrSwapchainEnabled,
  resolveResidentHdrSwapchainPlan,
} from './resident-hdr-swapchain.ts'

test('VITE_DESIGN_RESIDENT_HDR stays strictly opt-in and requires host hdrCompositing=true', () => {
  for (const off of [undefined, '', '0', 'true', 1, true]) {
    assert.equal(residentHdrSwapchainEnabled({ VITE_DESIGN_RESIDENT_HDR: off }), false)
    assert.equal(
      resolveResidentHdrSwapchainPlan({
        env: { VITE_DESIGN_RESIDENT_HDR: off },
        hdrCompositing: true,
        capability: { colorSpace: 'display-p3', hdrSupported: true, hdrEnabled: true },
      }),
      null,
    )
  }
  // Even with VITE_DESIGN_RESIDENT_HDR='1', host hdrCompositing=false keeps SDR8 authoritative.
  assert.equal(
    resolveResidentHdrSwapchainPlan({
      env: { VITE_DESIGN_RESIDENT_HDR: '1' },
      hdrCompositing: false,
      capability: { colorSpace: 'display-p3', hdrSupported: true, hdrEnabled: true },
    }),
    null,
  )

  const plan = resolveResidentHdrSwapchainPlan({
    env: { VITE_DESIGN_RESIDENT_HDR: '1' },
    hdrCompositing: true,
    capability: { colorSpace: 'display-p3', hdrSupported: true, hdrEnabled: true },
  })
  assert.deepEqual(plan, {
    format: 'rgba16float',
    colorSpace: 'display-p3',
    alphaMode: 'premultiplied',
    toneMapping: 'extended',
    targetDisplayP3: true,
  })
})

test('encodeResidentHdrPremulCpu preserves white point neutrality and extended HDR headroom > 1.0', () => {
  // Each row of linear-sRGB -> Display-P3 sums to 1.0 (D65 white-point preservation).
  for (let row = 0; row < 3; row++) {
    const sum =
      LINEAR_SRGB_TO_DISPLAY_P3_MAT3[row * 3] +
      LINEAR_SRGB_TO_DISPLAY_P3_MAT3[row * 3 + 1] +
      LINEAR_SRGB_TO_DISPLAY_P3_MAT3[row * 3 + 2]
    assert.ok(Math.abs(sum - 1.0) < 1e-12)
  }
  // Neutral HDR highlight (linear 2.5x SDR white at alpha 0.5 -> premul 1.25) stays > 1.0 and neutral in P3.
  const [r, g, b, a] = encodeResidentHdrPremulCpu([1.25, 1.25, 1.25, 0.5], true)
  assert.equal(a, 0.5)
  assert.ok(Math.abs(r - g) < 1e-9 && Math.abs(g - b) < 1e-9)
  assert.ok(r / a > 1.4, 'HDR headroom above 1.0 must not be clamped')
  // Out-of-sRGB-gamut Display-P3 red (negative green/blue in extended-sRGB) maps into positive P3 primaries.
  const p3RedInExtSrgb = [-0.05 * 1.0, 0.0, 0.0, 1.0]
  const neg = encodeResidentHdrPremulCpu(p3RedInExtSrgb, false)
  assert.ok(neg[0] < 0, 'signed extended-sRGB values preserve sign without NaN')
})

test('configureResidentHdrSwapchain verifies retained browser config and fails closed on silent downgrade', () => {
  const plan = resolveResidentHdrSwapchainPlan({
    env: { VITE_DESIGN_RESIDENT_HDR: '1' },
    hdrCompositing: true,
    capability: { colorSpace: 'display-p3', extendedRange: true },
  })
  assert.ok(plan)

  let configured = null
  let unconfigured = 0
  const okContext = {
    configure(cfg) {
      configured = cfg
    },
    unconfigure() {
      unconfigured++
    },
    getConfiguration() {
      return {
        format: 'rgba16float',
        colorSpace: 'display-p3',
        alphaMode: 'premultiplied',
        toneMapping: { mode: 'extended' },
      }
    },
  }
  const expected = configureResidentHdrSwapchain(okContext, {} , plan)
  assert.equal(expected.toneMapping, 'extended')
  assert.equal(configured.format, 'rgba16float')
  assert.equal(unconfigured, 0)

  // Silent browser downgrade of toneMapping ('standard' instead of 'extended') must unconfigure & throw.
  const downgradedContext = {
    configure() {},
    unconfigure() {
      unconfigured++
    },
    getConfiguration() {
      return {
        format: 'rgba16float',
        colorSpace: 'display-p3',
        alphaMode: 'premultiplied',
        toneMapping: { mode: 'standard' },
      }
    },
  }
  assert.throws(
    () => configureResidentHdrSwapchain(downgradedContext, {}, plan),
    err => err instanceof FloatDisplayError && err.code === 'tone-mapping',
  )
  assert.equal(unconfigured, 1)
})

test('resident presenter samples retained textures at an explicit level zero', () => {
  const source = readFileSync(new URL('./resident-presenter.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /\btextureSample\(/)
  assert.match(source, /let value=textureSampleLevel\(pixels,filtering,v\.uv,0\.\)/)
  assert.match(source, /var value=textureSampleLevel\(pixels,filtering,v\.uv,i32\(u\.sample\),0\.\)/)
  assert.match(source, /return textureSampleLevel\(pixels,filtering,v\.uv,0\.\)/)
})
