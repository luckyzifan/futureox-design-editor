import { describe, expect, it } from 'vitest'
import {
  createSharedAnimationScheduler,
  type AnimationFrameHost,
} from './animation-scheduler'
import {
  PIXEL_LIQUID_MAX_PIXELS,
  PIXEL_LIQUID_MIN_CELL_PX,
  curlNoise2D,
  pixelSizeForWidth,
  renderPixelLiquidFrame,
} from './pixel-liquid'

function createFakeRafHost() {
  let nextHandle = 1
  const pending = new Map<number, (ms: number) => void>()
  const host: AnimationFrameHost = {
    requestFrame(cb) {
      const id = nextHandle++
      pending.set(id, cb)
      return id
    },
    cancelFrame(id) {
      pending.delete(id)
    },
  }
  return {
    host,
    pendingCount: () => pending.size,
    tick(ms: number) {
      const batch = [...pending.entries()]
      pending.clear()
      for (const [, cb] of batch) cb(ms)
    },
  }
}

describe('createSharedAnimationScheduler', () => {
  it('runs a single shared rAF loop and honors visibility, pageHidden, and canvasInteracting gates', () => {
    const raf = createFakeRafHost()
    const scheduler = createSharedAnimationScheduler(raf.host, { fps: 30, maxAnimating: 2 })

    const calls: string[] = []
    const t1 = scheduler.join(s => calls.push(`1:${s.toFixed(3)}`))
    const t2 = scheduler.join(s => calls.push(`2:${s.toFixed(3)}`))
    const t3 = scheduler.join(s => calls.push(`3:${s.toFixed(3)}`))

    // Nothing visible -> no rAF scheduled.
    expect(raf.pendingCount()).toBe(0)
    expect(scheduler.stats().ticking).toBe(false)

    // Make 3 items visible -> still only 1 rAF handle, and maxAnimating caps draws at 2.
    t1.setVisible(true)
    t2.setVisible(true)
    t3.setVisible(true)
    expect(raf.pendingCount()).toBe(1)
    expect(scheduler.stats().animating).toBe(2)

    raf.tick(100)
    expect(calls).toEqual(['1:0.100', '2:0.100'])

    // Throttled inside 1/30s (~33.33ms): frame at 110ms does not redraw.
    raf.tick(110)
    expect(calls).toHaveLength(2)

    // Next frame after >= 33.33ms redraws both active surfaces.
    raf.tick(140)
    expect(calls).toHaveLength(4)

    // Active canvas gesture immediately cancels the rAF loop.
    scheduler.setCanvasInteracting(true)
    expect(raf.pendingCount()).toBe(0)
    expect(scheduler.stats().paused).toBe(true)
    expect(scheduler.stats().animating).toBe(0)

    // Resuming draws immediately on the first frame without waiting 1/fps.
    scheduler.setCanvasInteracting(false)
    expect(raf.pendingCount()).toBe(1)
    raf.tick(145)
    expect(calls).toHaveLength(6)

    // Page hidden also halts scheduling; releasing t1 promotes t3 into the 2-slot cap.
    scheduler.setPageHidden(true)
    expect(raf.pendingCount()).toBe(0)
    t1.release()
    scheduler.setPageHidden(false)
    raf.tick(200)
    expect(calls.slice(-2)).toEqual(['2:0.200', '3:0.200'])

    t2.release()
    t3.release()
    expect(raf.pendingCount()).toBe(0)
  })

  it('rejects invalid fps or maxAnimating values', () => {
    const raf = createFakeRafHost()
    expect(() => createSharedAnimationScheduler(raf.host, { fps: 0 })).toThrow(RangeError)
    expect(() => createSharedAnimationScheduler(raf.host, { fps: 240 })).toThrow(RangeError)
    expect(() => createSharedAnimationScheduler(raf.host, { maxAnimating: 0 })).toThrow(RangeError)
    expect(() => createSharedAnimationScheduler(raf.host, { maxAnimating: 65 })).toThrow(RangeError)
  })
})

describe('pixel-liquid curl noise + Bayer ordered dithering', () => {
  it('computes column-preserving cell sizes with a 4px floor', () => {
    expect(pixelSizeForWidth(0)).toBe(PIXEL_LIQUID_MIN_CELL_PX)
    expect(pixelSizeForWidth(-10)).toBe(PIXEL_LIQUID_MIN_CELL_PX)
    expect(pixelSizeForWidth(28)).toBe(PIXEL_LIQUID_MIN_CELL_PX)
    expect(pixelSizeForWidth(140)).toBe(10)
    expect(pixelSizeForWidth(280)).toBe(20)
  })

  it('produces an incompressible (divergence-free) 2D curl velocity field', () => {
    const h = 1e-4
    for (const [x, y, t] of [
      [0.4, 0.7, 0.25],
      [1.3, 1.9, 2.5],
      [2.1, 0.3, 5.0],
    ] as const) {
      const [vxPlus] = curlNoise2D(x + h, y, t, 3)
      const [vxMinus] = curlNoise2D(x - h, y, t, 3)
      const [, vyPlus] = curlNoise2D(x, y + h, t, 3)
      const [, vyMinus] = curlNoise2D(x, y - h, t, 3)
      const divergence = (vxPlus - vxMinus) / (2 * h) + (vyPlus - vyMinus) / (2 * h)
      expect(Math.abs(divergence)).toBeLessThan(1e-2)
    }
  })

  it('renders deterministic RGBA8 frames and rejects oversized or mismatched buffers', () => {
    const a = renderPixelLiquidFrame(32, 24, 1.25, { seed: 7 })
    const b = renderPixelLiquidFrame(32, 24, 1.25, { seed: 7 })
    const c = renderPixelLiquidFrame(32, 24, 2.25, { seed: 7 })

    expect(a.length).toBe(32 * 24 * 4)
    expect(a).toEqual(b)
    expect(a).not.toEqual(c)
    // Every alpha channel is non-zero in range [28, 255].
    for (let i = 3; i < a.length; i += 4) {
      expect(a[i]).toBeGreaterThanOrEqual(28)
      expect(a[i]).toBeLessThanOrEqual(255)
    }

    expect(() => renderPixelLiquidFrame(0, 16, 0)).toThrow(RangeError)
    expect(() => renderPixelLiquidFrame(512, 512, 0)).toThrow(RangeError)
    expect(PIXEL_LIQUID_MAX_PIXELS).toBe(256 * 256)
    expect(() => renderPixelLiquidFrame(16, 16, 0, {}, new Uint8ClampedArray(10))).toThrow(RangeError)
  })
})
