import { describe, expect, test } from 'vitest'
import {
  NATIVE_ADMISSION_FRAME_BUDGET_MS,
  NATIVE_ADMISSION_HIGH_MS,
  NATIVE_ADMISSION_IDLE,
  NATIVE_ADMISSION_LOW_MS,
  NativeRenderAdmission,
  nativeRenderQueueFull,
  nativeRenderRequestSuperseded,
  nextNativeAdmission,
  selectNativeAdmissionFrameBudgetMs,
} from './native-render-admission'

const sample = (tileMs: number, queueDepth = 0, queueFull = false) => ({ tileMs, queueDepth, queueFull })

describe('native render admission loop', () => {
  test('zero load keeps the kernel gesture batch unchanged', () => {
    const admission = new NativeRenderAdmission()
    for (const kernel of [1, 2, 8]) {
      expect(admission.limit(kernel, sample(0, 0))).toBe(kernel)
      expect(admission.limit(kernel, sample(0, 64))).toBe(kernel)
    }
    expect(NATIVE_ADMISSION_IDLE).toEqual({ engaged: false, limit: 0 })
  })

  test('a measured slow tile collapses the batch to the frame-budget formula', () => {
    const admission = new NativeRenderAdmission()
    expect(admission.limit(8, sample(100, 8))).toBe(1)
    // A tile that fits inside half the budget admits two, never the kernel's eight.
    expect(admission.limit(8, sample(16, 8))).toBe(2)
    expect(admission.limit(2, sample(100, 8))).toBe(1)
    expect(admission.limit(1, sample(100, 8))).toBe(1)
  })

  test('a full queue admits one tile, then a fast measured sample releases the pacing', () => {
    const admission = new NativeRenderAdmission()
    expect(admission.limit(8, sample(4, 0, true))).toBe(1)
    expect(admission.limit(8, sample(4, 8))).toBe(8)
  })

  test('hysteresis: the hold band keeps pressure only while work is queued', () => {
    const engaged = nextNativeAdmission(NATIVE_ADMISSION_IDLE, 8, sample(NATIVE_ADMISSION_HIGH_MS + 1, 8))
    expect(engaged.limit).toBe(1)
    const inBand = NATIVE_ADMISSION_LOW_MS + 1
    expect(nextNativeAdmission(engaged.state, 8, sample(inBand, 8)).limit).toBe(1)
    expect(nextNativeAdmission(engaged.state, 8, sample(inBand, 0)).state.engaged).toBe(false)
    expect(nextNativeAdmission(engaged.state, 8, sample(NATIVE_ADMISSION_LOW_MS - 1, 8)).state.engaged).toBe(false)
  })

  test('recovery is bounded to one doubling per observation', () => {
    let state = nextNativeAdmission(NATIVE_ADMISSION_IDLE, 8, sample(200, 8)).state
    expect(state.limit).toBe(1)
    const step = nextNativeAdmission(state, 8, sample(NATIVE_ADMISSION_LOW_MS, 8))
    state = step.state
    expect(step.limit).toBe(2)
    // Still inside the band: the target is the formula, never two doublings.
    expect(nextNativeAdmission(state, 8, sample(NATIVE_ADMISSION_LOW_MS, 8)).limit).toBe(2)
    // Below the low watermark the pacing releases in one step.
    expect(nextNativeAdmission(state, 8, sample(8, 8)).limit).toBe(8)
  })

  test('a stateful owner converges without oscillating between one and eight', () => {
    const admission = new NativeRenderAdmission()
    const trace: number[] = []
    for (const tileMs of [80, 80, 40, 30, 20, 10]) trace.push(admission.limit(8, sample(tileMs, 16)))
    expect(trace).toEqual([1, 1, 1, 1, 1, 8])
  })

  test('the kernel ceiling still bounds every admission', () => {
    const admission = new NativeRenderAdmission()
    expect(admission.limit(1, sample(2, 64))).toBe(1)
    expect(admission.limit(2, sample(2, 64))).toBe(2)
    expect(admission.limit(8, sample(2, 64))).toBe(8)
  })

  test('invalid input fails closed instead of guessing an admission', () => {
    for (const kernel of [0, -1, 9, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => nextNativeAdmission(NATIVE_ADMISSION_IDLE, kernel, sample(1))).toThrow('Invalid native admission')
    }
    // Unknown measurements are treated as idle, never as pressure.
    expect(nextNativeAdmission(NATIVE_ADMISSION_IDLE, 8, sample(Number.NaN, 8)).limit).toBe(8)
    expect(nextNativeAdmission(NATIVE_ADMISSION_IDLE, 8, { tileMs: -5, queueDepth: -2 }).limit).toBe(8)
  })

  test('queue full and superseded errors classify structurally', () => {
    expect(nativeRenderQueueFull(new Error('Native render queue full'))).toBe(true)
    expect(nativeRenderQueueFull({ code: 'QUEUE_FULL', message: 'refused' })).toBe(true)
    expect(nativeRenderQueueFull('Backend queue full')).toBe(true)
    expect(nativeRenderQueueFull(new Error('Scene path budget exceeded'))).toBe(false)
    expect(nativeRenderRequestSuperseded(new Error('Native render request superseded'))).toBe(true)
    expect(nativeRenderRequestSuperseded({ code: 'SUPERSEDED' })).toBe(true)
    expect(nativeRenderRequestSuperseded(new Error('Layout command document was superseded'))).toBe(false)
    expect(nativeRenderRequestSuperseded(new Error('Native render timed out'))).toBe(false)
  })

  test('host display refresh and frame budget pins scale the admission loop within bounded host ceilings (#2217)', () => {
    expect(selectNativeAdmissionFrameBudgetMs()).toBe(NATIVE_ADMISSION_FRAME_BUDGET_MS)
    expect(selectNativeAdmissionFrameBudgetMs(60)).toBe(32)
    expect(selectNativeAdmissionFrameBudgetMs(120)).toBe(17)
    expect(selectNativeAdmissionFrameBudgetMs(144)).toBe(14)
    expect(selectNativeAdmissionFrameBudgetMs(240)).toBe(9)
    expect(selectNativeAdmissionFrameBudgetMs(1000)).toBe(8)
    expect(selectNativeAdmissionFrameBudgetMs(120, 10)).toBe(20)
    expect(selectNativeAdmissionFrameBudgetMs(120, 2)).toBe(8)
    expect(selectNativeAdmissionFrameBudgetMs(120, 99)).toBe(64)
    expect(selectNativeAdmissionFrameBudgetMs(Number.NaN)).toBe(32)
    // Bounded fractional refresh rates now scale the two-frame budget too.
    expect(selectNativeAdmissionFrameBudgetMs(59.94)).toBe(32)
    expect(selectNativeAdmissionFrameBudgetMs(23.976)).toBe(32)
    expect(selectNativeAdmissionFrameBudgetMs(60.5)).toBe(32)
    expect(selectNativeAdmissionFrameBudgetMs(119.88)).toBe(17)
    expect(selectNativeAdmissionFrameBudgetMs(144.5)).toBe(14)
    for (const hz of [0, -60, 1000.001, 1001, 119.8801, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])
      expect(selectNativeAdmissionFrameBudgetMs(hz)).toBe(32)

    const admission120 = new NativeRenderAdmission()
    // At 120 Hz (17 ms two-frame budget), a 22 ms tile exceeds the budget and drops batch to 1,
    // whereas at 60 Hz (32 ms budget) 22 ms is below 32 ms and stays unengaged.
    expect(admission120.limit(8, sample(22, 8), selectNativeAdmissionFrameBudgetMs(120))).toBe(1)
    const admission119_88 = new NativeRenderAdmission()
    expect(admission119_88.limit(8, sample(22, 8), selectNativeAdmissionFrameBudgetMs(119.88))).toBe(1)
    const admission60 = new NativeRenderAdmission()
    expect(admission60.limit(8, sample(22, 8), selectNativeAdmissionFrameBudgetMs(60))).toBe(8)
  })
})