import { describe, expect, it } from 'vitest'
import { defaultColorSettings } from '../color'
import {
  createRenderPolicy,
  hostRenderPolicy,
  usesDisplayArithmetic,
  usesProgressiveNativeRepair,
  usesTransientDisplayFilters,
} from './render-policy'
import { ColorPresenter } from './color-presenter'
import { DecodedImageCache, imageCacheVictims } from './decoded-image-cache'
import {
  navigationCoverageBounds,
  navigationCoverageFlight,
  navigationHasCoverage,
} from './navigation-coverage'
import { inheritRenderFailure, renderFailureFields } from './render-failure-telemetry'
import { renderErrorWithBudget } from './render-diagnostics'

function withGlobal<T>(key: string, value: unknown, fn: () => Promise<T>): Promise<T> {
  const prev = Object.getOwnPropertyDescriptor(globalThis, key)
  Object.defineProperty(globalThis, key, { value, configurable: true, writable: true })
  return fn().finally(() => {
    if (prev) Object.defineProperty(globalThis, key, prev)
    else delete (globalThis as Record<string, unknown>)[key]
  })
}

describe('Issue #8111 (R81-G5): kernel render policy, presenter, decode cache, coverage, telemetry', () => {
  describe('render-policy.ts', () => {
    it('never enables transient display filters or display arithmetic on readback requests', () => {
      const normal = createRenderPolicy(false)
      expect(usesTransientDisplayFilters(normal, { renderIntent: 'preview' })).toBe(true)
      expect(usesTransientDisplayFilters(normal, { renderIntent: 'preview', readback: true })).toBe(false)
      expect(usesTransientDisplayFilters(normal, { renderIntent: 'canvas', readback: true })).toBe(false)

      expect(usesDisplayArithmetic(normal, { renderIntent: 'preview' })).toBe(true)
      expect(usesDisplayArithmetic(normal, { renderIntent: 'preview', readback: true })).toBe(false)
      expect(usesDisplayArithmetic(normal, { renderIntent: 'canvas', readback: true })).toBe(false)
    })

    it('never allows experimental flag "1" to bypass host policy in usesProgressiveNativeRepair', () => {
      const desktop = hostRenderPolicy(true, false, false, false, false, true)
      expect(usesProgressiveNativeRepair(desktop, 'webgpu', '1', true)).toBe(true)
      expect(usesProgressiveNativeRepair(desktop, 'webgpu', '1', false)).toBe(false)
      expect(usesProgressiveNativeRepair(desktop, 'cpu', '1', true)).toBe(false)
      expect(usesProgressiveNativeRepair(desktop, 'webgl2', '1', true)).toBe(false)

      const cpuOnly = hostRenderPolicy(true, true, false, false, false, true)
      const hdr = hostRenderPolicy(true, false, true, false, false, true)
      const nonDesktop = hostRenderPolicy(false, false, false, false, false, true)
      const noDisplay = hostRenderPolicy(true, false, false, false, false, false)
      for (const policy of [cpuOnly, hdr, nonDesktop, noDisplay]) {
        expect(usesProgressiveNativeRepair(policy, 'webgpu', '1', true)).toBe(false)
      }
    })
  })

  describe('color-presenter.ts', () => {
    it('rejects non-positive / non-integer dimensions, rolls back configure() atomically, and preserves bitmapTransport in fork()', async () => {
      let failNextConfigure = false
      let p3Display = false
      const makeCanvas = () => {
        const configs: Record<string, unknown>[] = []
        const context = {
          configure(cfg: Record<string, unknown>) {
            if (failNextConfigure) throw new Error('configure boom')
            configs.push(cfg)
          },
          getConfiguration: () => configs[configs.length - 1] ?? null,
          getCurrentTexture: () => ({}),
          unconfigure() {},
        }
        return { getContext: () => context, dataset: {}, width: 0, height: 0 } as unknown as HTMLCanvasElement
      }
      const canvas = makeCanvas()
      const forkCanvas = makeCanvas()
      const gpuDevice = {
        destroy() {},
        lost: new Promise<void>(() => {}),
        limits: { maxTextureDimension2D: 8192 },
        queue: { writeTexture() {}, onSubmittedWorkDone: async () => {} },
        pushErrorScope() {},
        popErrorScope: async () => null,
      }
      const gpu = { requestAdapter: async () => ({ requestDevice: async () => gpuDevice }) }
      const fakeWindow = {
        matchMedia: (query: string) => ({
          get matches() {
            return query.includes('p3') ? p3Display : false
          },
        }),
      }

      await withGlobal('window', fakeWindow, () =>
        withGlobal('navigator', { gpu }, () =>
          withGlobal('GPUTextureUsage', { RENDER_ATTACHMENT: 1, COPY_DST: 2, COPY_SRC: 4 }, async () => {
            const presenter = await ColorPresenter.create(canvas, false)
            const srgbSettings = { ...defaultColorSettings(), documentSpace: 'srgb' as const }

            // Invalid width/height fail closed in present()
            for (const [w, h] of [[0, 10], [-4, 10], [10, 0], [10.5, 10], [Number.NaN, 10], [Number.POSITIVE_INFINITY, 10]]) {
              await expect(presenter.present(new Float32Array(4), w, h, srgbSettings)).rejects.toThrow(/无效/)
            }

            // Initial presentation is srgb / SDR
            await presenter.present(new Float32Array(4 * 4 * 4), 4, 4, srgbSettings)
            expect(presenter.space).toBe('srgb')
            expect(presenter.hdr).toBe(false)

            // Display transitions to P3, but context.configure fails -> space/hdr stay atomically at 'srgb' / false
            p3Display = true
            failNextConfigure = true
            await expect(presenter.present(new Float32Array(4 * 4 * 4), 4, 4, srgbSettings)).rejects.toThrow()
            expect(presenter.space).toBe('srgb')
            expect(presenter.hdr).toBe(false)

            // fork() preserves bitmapTransport
            failNextConfigure = false
            p3Display = false
            presenter.bitmapTransport = true
            const forked = presenter.fork(forkCanvas)
            expect(forked.bitmapTransport).toBe(true)
            presenter.dispose()
            forked.dispose()
          }),
        ),
      )
    })
  })

  describe('decoded-image-cache.ts', () => {
    const img = (bytes = 4) => ({ width: 1, height: 1, data: new Uint8Array(bytes) })

    it('evicts stale existing entry when a valid replacement exceeds cache budget', () => {
      const cache = new DecodedImageCache(400)
      cache.begin('s')
      const original = img(4)
      expect(cache.set('s', 'k:img', original)).toBe(true)
      expect(cache.get('s', 'k:img')).toBe(original)

      // Oversized valid replacement must remove the stale entry instead of keeping stale pixels
      const huge = { width: 1, height: 1, data: new Uint8Array(new ArrayBuffer(1024), 0, 4) }
      expect(cache.set('s', 'k:img', huge)).toBe(false)
      expect(cache.get('s', 'k:img')).toBeUndefined()
      expect(cache.size).toBe(0)
    })

    it('evicts scratch entries before decoded entries across inactive buckets', () => {
      // Bucket overhead = 128 + scope.length*2; entry overhead = 128 + key.length*2 + data.byteLength
      // 3 scopes (~440 B) + 3 entries (~450 B) = ~890 B; cap at 760 B forces exactly 1 eviction.
      const cache = new DecodedImageCache(760)
      cache.begin('old-decoded')
      const decoded = img(4)
      expect(cache.set('old-decoded', 'f:decoded', decoded)).toBe(true)

      cache.begin('new-scratch')
      const scratch = img(4)
      expect(cache.set('new-scratch', 'window:tmp', scratch)).toBe(true)

      // Trigger eviction from a third active scope
      cache.begin('active')
      expect(cache.set('active', 'f:cur', img(4))).toBe(true)

      // Older decoded entry must survive while newer scratch entry is evicted first
      cache.begin('new-scratch')
      expect(cache.get('new-scratch', 'window:tmp')).toBeUndefined()
      cache.begin('old-decoded')
      expect(cache.get('old-decoded', 'f:decoded')).toBe(decoded)
    })

    it('computes imageCacheVictims 3/4 target accurately with BigInt for large safe-integer budgets', () => {
      // Number.MAX_SAFE_INTEGER - 2 = 9007199254740989:
      // Float64 Math.floor((budget * 3) / 4) rounds up to 6755399441055742,
      // while exact BigInt (BigInt(budget) * 3n) / 4n is 6755399441055741.
      const budget = Number.MAX_SAFE_INTEGER - 2
      const exactTarget = Number((BigInt(budget) * 3n) / 4n)
      const victims = imageCacheVictims([
        { key: 'a', bytes: budget - exactTarget, lastUsed: 1 },
        { key: 'b', bytes: exactTarget + 1, lastUsed: 2 },
      ], budget)
      expect(victims).toEqual(['a', 'b'])

      const exactFitVictims = imageCacheVictims([
        { key: 'a', bytes: budget - exactTarget + 1, lastUsed: 1 },
        { key: 'b', bytes: exactTarget, lastUsed: 2 },
      ], budget)
      expect(exactFitVictims).toEqual(['a'])
    })
  })

  describe('navigation-coverage.ts', () => {
    it('does not cancel an already-delivered tile in cancelObsoleteZoomOut', () => {
      let cancelled = 0
      const flight = navigationCoverageFlight<string>({}, 1, {
        zoom: 2,
        bounds: { x: 0, y: 0, width: 50, height: 50 },
        cancel() { cancelled += 1 },
      })
      flight.tile = 'delivered-tile'
      expect(flight.cancelObsoleteZoomOut({ x: 0, y: 0, zoom: 0.5 }, 100, 100)).toBe(false)
      expect(cancelled).toBe(0)
      expect(flight.cancellationRequested).toBe(false)
    })

    it('fails closed on NaN, Infinity, zero, or negative zoom/dimensions', () => {
      const zero = { x: 0, y: 0, width: 0, height: 0 }
      const validView = { x: 0, y: 0, zoom: 1 }
      const validBounds = { x: 0, y: 0, width: 100, height: 100 }
      expect(navigationCoverageBounds({ x: Number.NaN, y: 0, zoom: 1 }, 100, 100)).toEqual(zero)
      expect(navigationCoverageBounds({ x: 0, y: 0, zoom: 0 }, 100, 100)).toEqual(zero)
      expect(navigationCoverageBounds({ x: 0, y: 0, zoom: -1 }, 100, 100)).toEqual(zero)
      expect(navigationCoverageBounds(validView, 0, 100)).toEqual(zero)
      expect(navigationCoverageBounds(validView, 100, Number.POSITIVE_INFINITY)).toEqual(zero)

      const flight = navigationCoverageFlight<string>({}, 1, {
        zoom: 1,
        bounds: validBounds,
        cancel() {},
      })
      expect(flight.coversViewport({ x: 0, y: 0, zoom: 0 }, 100, 100)).toBe(false)
      expect(flight.coversViewport({ x: Number.NaN, y: 0, zoom: 1 }, 100, 100)).toBe(false)

      const badSourceFlight = navigationCoverageFlight<string>({}, 1, {
        zoom: 1,
        bounds: { x: Number.NaN, y: 0, width: 100, height: 100 },
        cancel() {},
      })
      expect(badSourceFlight.coversViewport(validView, 100, 100)).toBe(false)
      expect(navigationHasCoverage([], { x: 0, y: 0, zoom: Number.NaN }, 100, 100)).toBe(false)
      expect(navigationHasCoverage([], validView, 0, 100)).toBe(false)
    })
  })

  describe('render-failure-telemetry.ts', () => {
    it('aligns MAX_FAILURE_BUDGET_BYTES with 64 GiB and preserves budgetDiagnostic across inheritRenderFailure without invoking getters', () => {
      const budget32GiB = {
        requestedBytes: 16 * 1024 ** 3,
        workingBytes: 24 * 1024 ** 3,
        budgetBytes: 32 * 1024 ** 3,
        width: 4096,
        height: 4096,
        coherent: true,
      }
      const source = renderErrorWithBudget('Compositing memory budget exceeded', undefined, budget32GiB)
      const sourceFields = renderFailureFields(source)
      expect(sourceFields.failureCategory).toBe(3)
      expect(sourceFields.failureCode).toBe(149)
      expect(sourceFields.failureBudgetAvailable).toBe(1)
      expect(sourceFields.failureBudgetBytes).toBe(32 * 1024 ** 3)

      const wrapped = inheritRenderFailure(source, new Error('wrapped'))
      const wrappedFields = renderFailureFields(wrapped)
      expect(wrappedFields.failureCategory).toBe(3)
      expect(wrappedFields.failureCode).toBe(149)
      expect(wrappedFields.failureBudgetAvailable).toBe(1)
      expect(wrappedFields.failureRequestedBytes).toBe(16 * 1024 ** 3)

      // Hostile getter on source must never be invoked
      let getterCalls = 0
      const hostile = new Error('Compositing memory budget exceeded')
      Object.defineProperty(hostile, 'budgetDiagnostic', {
        get() { getterCalls += 1; throw new Error('secret') },
      })
      const safeWrapped = inheritRenderFailure(hostile, new Error('safe'))
      expect(getterCalls).toBe(0)
      expect(renderFailureFields(safeWrapped).failureBudgetAvailable).toBe(0)
    })

    it('classifies all 5 kernel memory pressure errors as category 3 (codes 149..153)', () => {
      const expected: Array<[string, number]> = [
        ['Compositing memory budget exceeded', 149],
        ['Combined zoom source dependency halo exceeds 2048 device pixels', 150],
        ['Zoom source filter halo exceeds 2048 device pixels', 151],
        ['Frame compositing work budget exceeded', 152],
        ['Layer surface exceeds 16 million pixels', 153],
      ]
      for (const [message, code] of expected) {
        const fields = renderFailureFields(new Error(message))
        expect(fields.failureCategory).toBe(3)
        expect(fields.failureCode).toBe(code)
      }
    })
  })
})
