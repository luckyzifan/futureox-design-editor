// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { DecodedImageCache } from './decoded-image-cache'
import {
  ANALYTIC_GRADIENT_FLOATS,
  acceptAnalyticGradientBatch,
  analyticSolidBrushes,
  analyticSolidLeaf,
  packAnalyticSolids,
  planAnalyticSolidBatches,
  type AnalyticSolid,
} from './gpu/analytic-solid-batch'
import { TexturePrefix } from './gpu/texture-prefix'
import type { GpuNode, GpuScene } from './gpu/types'
import { canDeferActiveZoomComposite, NavigationBacking } from './navigation-backing'
import { estimatedTileResidencyBytes } from './page-memory-policy'
import type { ResidentAcknowledgement } from './resident-presentation'
import {
  managedSceneImageLoader,
  SceneImageHydration,
  type ImageContext,
} from './scene-image-hydration'
import {
  planTileAdmission,
  TileAdmissionBudgetError,
  TileAdmissionTracker,
  type AdmissionTile,
} from './tile-admission'

type TestTile = AdmissionTile & { serial: number }

function makeTile(key: string, width = 16, height = 16, prefetch?: true): TestTile {
  return {
    key,
    serial: 1,
    bytes: new Uint8Array(Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0 ? width * height * 4 : 64),
    gpuTile: 1,
    width,
    height,
    ...(prefetch !== undefined ? { prefetch } : {}),
  }
}

function makeAck(x: number, y: number, zoom: number, width = 400, height = 300): ResidentAcknowledgement {
  return {
    view: { x, y, zoom },
    width,
    height,
    dpr: 1,
    ids: [1],
    preview: false,
    interaction: false,
  }
}

function makeGpuLeaf(overrides: Partial<GpuNode> = {}): GpuNode {
  return {
    id: 'n1',
    kind: 'rectangle',
    rect: { x: 0, y: 0, w: 50, h: 50 },
    opacity: 1,
    blend: 'normal',
    passthrough: false,
    mask: false,
    maskId: undefined,
    clip: false,
    children: [],
    fills: [{ kind: 'solid', color: '#ff0000', visible: true, opacity: 1, blend: 'normal' }],
    fill: { rect: { x: 0, y: 0, w: 50, h: 50 }, analyticRect: [0, 0, 50, 50] },
    strokes: [],
    effects: [],
    ...overrides,
  } as unknown as GpuNode
}

function makePngHeaderDataUrl(width: number, height: number): string {
  const bytes = new Uint8Array(24)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
  bytes.set([0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52], 8)
  const view = new DataView(bytes.buffer)
  view.setUint32(16, width, false)
  view.setUint32(20, height, false)
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return `data:image/png;base64,${btoa(binary)}`
}

function makePackedGradient(nodeW: number, nodeH: number, fieldW: number, fieldH: number): Float32Array {
  const texels = fieldW * fieldH
  const data = new Float32Array(ANALYTIC_GRADIENT_FLOATS + texels * 4)
  data[0] = 0; data[1] = 0; data[2] = nodeW; data[3] = nodeH
  data[6] = 0; data[7] = 2
  data[8] = 0; data[9] = 0; data[10] = nodeW; data[11] = nodeH
  data[12] = 0; data[13] = 0; data[14] = nodeW; data[15] = nodeH
  data[16] = 1
  data[17] = 0; data[18] = 0; data[19] = nodeW; data[20] = nodeH
  data[21] = 0; data[22] = 0
  data[23] = fieldW; data[24] = fieldH
  data[25] = ANALYTIC_GRADIENT_FLOATS / 4
  data[26] = 2
  data[27] = 1; data[28] = 1; data[29] = 0; data[30] = 0; data[31] = 0
  data[32] = 0; data[33] = 1; data[34] = 0; data[35] = 0; data[36] = 1
  data[40] = 1; data[41] = 0; data[42] = 0; data[43] = 1; data[44] = 1
  for (let t = 0; t < texels; t++) {
    const off = ANALYTIC_GRADIENT_FLOATS + t * 4
    data[off] = 0; data[off + 1] = 1; data[off + 2] = 0.5; data[off + 3] = 0
  }
  return data
}

describe('Issue #8182 (R83-G5): frontend kernel & GPU pipeline regressions', () => {
  describe('tile-admission.ts', () => {
    it('never self-evicts an over-budget prefetch incoming tile, normalizes tracked held errors, preserves bytes on failed refresh, and supports bytesWith after reset', () => {
      // 1. Over-budget incoming prefetch tile rejects with TileAdmissionBudgetError in untracked mode.
      const hugePrefetch = makeTile('huge-prefetch', 64, 64, true)
      const tinyBudget = 64
      expect(() =>
        planTileAdmission(new Map<string, TestTile>(), hugePrefetch, {
          budget: tinyBudget,
          used: new Set(),
          held: [],
          pinned: () => false,
        }),
      ).toThrow(TileAdmissionBudgetError)

      const tracker = new TileAdmissionTracker<TestTile>()
      const live = new Map<string, TestTile>()
      for (let i = 0; i < 18; i++) {
        const t = makeTile(`t-${i}`, 8, 8)
        t.gpuTile = i + 10
        live.set(t.key, t)
      }
      // Warm tracker into tracked mode (>= 16 tiles, 2 deliveries).
      const warmA = makeTile('warm-a', 8, 8)
      warmA.gpuTile = 100
      const step1 = planTileAdmission(live, warmA, {
        budget: 10_000_000,
        used: new Set(),
        held: [],
        pinned: () => false,
        tracker,
      })
      const warmB = makeTile('warm-b', 8, 8)
      warmB.gpuTile = 101
      const step2 = planTileAdmission(step1.map, warmB, {
        budget: 10_000_000,
        used: new Set(),
        held: [],
        pinned: () => false,
        tracker,
      })

      // 2. Failed refresh in tracked mode preserves tracker.bytes intact.
      const beforeBytes = tracker.bytes
      expect(beforeBytes).toBeGreaterThan(0)
      const mutated = step2.map.get('t-0')
      expect(mutated).toBeDefined()
      if (mutated) {
        mutated.width = Number.NaN
        expect(() => tracker.refresh(mutated)).toThrow(RangeError)
        expect(tracker.bytes).toBe(beforeBytes)
        mutated.width = 8
      }

      // 3. Over-budget incoming prefetch tile in tracked mode rejects with TileAdmissionBudgetError (never self-evicts).
      const overBudgetPrefetch = makeTile('huge-tracked', 512, 512, true)
      overBudgetPrefetch.gpuTile = 200
      expect(() =>
        planTileAdmission(step2.map, overBudgetPrefetch, {
          budget: 1024,
          used: new Set(),
          held: [],
          pinned: () => false,
          tracker,
        }),
      ).toThrow(TileAdmissionBudgetError)

      // 4. Invalid held tile in tracked mode throws TileAdmissionBudgetError (not raw RangeError).
      const warmC = makeTile('warm-c', 8, 8)
      warmC.gpuTile = 102
      const step3 = planTileAdmission(step2.map, warmC, {
        budget: 10_000_000,
        used: new Set(),
        held: [],
        pinned: () => false,
        tracker,
      })
      const badHeld = makeTile('bad-held', Number.NaN, 16)
      badHeld.gpuTile = 201
      const okIncoming = makeTile('ok-in', 8, 8)
      okIncoming.gpuTile = 202
      expect(() =>
        planTileAdmission(step3.map, okIncoming, {
          budget: 10_000_000,
          used: new Set(),
          held: [badHeld],
          pinned: () => false,
          tracker,
        }),
      ).toThrow(TileAdmissionBudgetError)

      // 5. bytesWith works immediately after reset().
      tracker.reset()
      expect(tracker.bytes).toBe(0)
      expect(tracker.bytesWith([])).toBe(0)
      expect(tracker.bytesWith([warmA])).toBe(estimatedTileResidencyBytes([warmA]))
    })
  })

  describe('navigation-backing.ts', () => {
    it('never defers off-screen >2x zoom composites and guards show() against zero-dimension surfaces', () => {
      const backing = makeAck(0, 0, 1, 400, 300)
      const offscreenZoomIn = { view: { x: -10000, y: 0, zoom: 3 }, width: 400, height: 300, dpr: 1 }
      expect(canDeferActiveZoomComposite(backing, offscreenZoomIn, [{ gpuTile: 1, zoom: 1 }], false)).toBe(false)

      const coveredZoomIn = { view: { x: -20, y: -20, zoom: 2.5 }, width: 400, height: 300, dpr: 1 }
      expect(canDeferActiveZoomComposite(backing, coveredZoomIn, [{ gpuTile: 1, zoom: 1 }], false)).toBe(true)

      // Zero-dimension surface hides cleanly instead of writing Infinity/NaN into CSS transform.
      const host = document.createElement('div')
      const nb = new NavigationBacking(host)
      const internal = nb as unknown as {
        frame?: ResidentAcknowledgement
        surface?: HTMLCanvasElement
        clip?: HTMLDivElement
      }
      const zeroCanvas = document.createElement('canvas')
      zeroCanvas.width = 0
      zeroCanvas.height = 0
      const clipDiv = document.createElement('div')
      clipDiv.style.display = 'block'
      clipDiv.appendChild(zeroCanvas)
      host.appendChild(clipDiv)
      internal.surface = zeroCanvas
      internal.clip = clipDiv
      internal.frame = makeAck(0, 0, 1, 400, 300)
      nb.show(makeAck(0, 0, 1, 400, 300), { view: { x: -300, y: 0, zoom: 1 }, width: 400, height: 300 })
      expect(zeroCanvas.style.transform).not.toMatch(/Infinity|NaN/)
      expect(clipDiv.style.display).toBe('none')
      nb.dispose()
    })
  })

  describe('texture-prefix.ts', () => {
    it('always unmaps readback buffer on getMappedRange error and strictly validates channels and all input texture formats', async () => {
      const globals = globalThis as Record<string, unknown>
      const prevMapMode = globals.GPUMapMode
      globals.GPUMapMode = { READ: 1, WRITE: 2 }
      try {
        let unmapped = 0
        const fakeReadback = {
          mapAsync: async () => undefined,
          getMappedRange: () => {
            throw new Error('simulated mapped range error')
          },
          unmap: () => {
            unmapped += 1
          },
        }
        const prefix = Object.create(TexturePrefix.prototype) as TexturePrefix
        ;(prefix as unknown as { readback: unknown }).readback = fakeReadback

        await expect(prefix.readCounters()).rejects.toThrow('simulated mapped range error')
        expect(unmapped).toBe(1)

        // canEncode validates channels in 1..15 and checks formats of inputs[0..2].
        const base = new Float32Array(256)
        base[0] = 0; base[1] = 0; base[2] = 64; base[3] = 64
        base[4] = 0; base[5] = 0; base[6] = 64; base[7] = 64
        base[36] = 4; base[38] = 0; base[39] = 3; base[242] = 0
        const makeTex = (format: GPUTextureFormat) => ({ width: 64, height: 64, format }) as unknown as GPUTexture
        const target = makeTex('rgba32float')
        const goodInputs = [makeTex('rgba32float'), makeTex('rgba32float'), makeTex('rgba32float')]
        const rect = { x: 0, y: 0, w: 64, h: 64 }

        expect(prefix.canEncode(target, goodInputs, base, 4, 'tent', rect, 15)).toBe(true)
        for (const badChannels of [-1, 0, 16, 31, 1.5, Number.NaN]) {
          expect(prefix.canEncode(target, goodInputs, base, 4, 'tent', rect, badChannels)).toBe(false)
        }
        expect(
          prefix.canEncode(target, [makeTex('rgba32float'), makeTex('r8unorm'), makeTex('rgba32float')], base, 4, 'tent', rect, 15),
        ).toBe(false)
        expect(
          prefix.canEncode(target, [makeTex('rgba32float'), makeTex('rgba32float'), makeTex('r8unorm')], base, 4, 'tent', rect, 15),
        ).toBe(false)
      } finally {
        if (prevMapMode === undefined) delete globals.GPUMapMode
        else globals.GPUMapMode = prevMapMode
      }
    })
  })

  describe('scene-image-hydration.ts', () => {
    it('rejects negative/non-integer mip levels fail-closed and checks source dimensions at level 0', async () => {
      const cache = new DecodedImageCache(1024 * 1024)
      const kernel = {
        image_info: vi.fn(() => '[4,4]'),
        image_info_at_level: vi.fn(() => '[2,2]'),
        image_rgba8: vi.fn(() => new Uint8Array(64)),
        image_linear: vi.fn(() => new Float32Array(64)),
        image_rgba8_at_level: vi.fn(() => new Uint8Array(16)),
        image_linear_at_level: vi.fn(() => new Float32Array(16)),
      }
      const context: ImageContext = { kernel, settings: 'null', scope: 'scope' }
      const persistence = {
        key: async (uri: string, variant: string) => `${variant}:${uri}`,
        read: async () => ({ width: 2, height: 2, data: new Uint8Array(16) }),
        write: async () => undefined,
      }
      const loader = managedSceneImageLoader(cache, () => context, persistence)
      for (const badLevel of [-1, -2, 1.5, Number.NaN]) {
        expect(() => loader('img://test', true, badLevel)).toThrow(RangeError)
      }
      expect(kernel.image_info).not.toHaveBeenCalled()
      expect(kernel.image_rgba8).not.toHaveBeenCalled()

      // Level-0 persisted record with mismatched dimensions (2x2 for 100x100 PNG source) is rejected.
      const src100 = makePngHeaderDataUrl(100, 100)
      const hydration = new SceneImageHydration(cache, context, persistence, () => true)
      const compiledScene = {
        version: 8,
        width: 100,
        height: 100,
        extent: { x: 0, y: 0, w: 100, h: 100 },
        view: { x: 0, y: 0, zoom: 1 },
        transparent: true,
        background: '#ffffff',
        grid: false,
        roots: ['n1'],
        vertices: [],
        floatCompositing: false,
        nodes: {
          n1: {
            id: 'n1',
            children: [],
            fills: [{ kind: 'image', image: src100, visible: true, opacity: 1, blend: 'normal' }],
            strokes: [],
            effects: [],
            matrix: [1, 0, 0, 1, 0, 0],
          },
        },
      } as unknown as GpuScene
      await hydration.hydrate(compiledScene)
      expect(cache.get('scope', `b:L0:${src100}`)).toBeUndefined()
    })
  })

  describe('analytic-solid-batch.ts', () => {
    it('enforces previewSource exclusion, filters invisible strokes, validates pack/plan inputs, and checks separable gradient field dimensions', () => {
      const target = { x: 0, y: 0, w: 200, h: 200 }
      const color = () => [1, 0, 0] as const
      const alpha = () => 1

      // previewSource excluded by both analyticSolidLeaf and analyticSolidBrushes.
      const previewNode = makeGpuLeaf({ previewSource: { uri: 'img://p' } as unknown as GpuNode['previewSource'] })
      expect(analyticSolidLeaf(previewNode, target, 0, color, alpha)).toBeUndefined()
      expect(analyticSolidBrushes(previewNode, target, 0, color, alpha)).toBeUndefined()

      // Invisible strokes are filtered out so valid fill-only node is accepted by analyticSolidBrushes.
      const hiddenStrokeNode = makeGpuLeaf({
        strokes: [
          {
            paint: { kind: 'solid', color: '#000000', visible: false, opacity: 1, blend: 'normal' },
            path: { rect: { x: 0, y: 0, w: 50, h: 50 } },
          },
        ] as unknown as GpuNode['strokes'],
      })
      const brushes = analyticSolidBrushes(hiddenStrokeNode, target, 0, color, alpha)
      expect(brushes).toHaveLength(1)

      // packAnalyticSolids rejects NaN / negative dimensions.
      const validSolid: AnalyticSolid = {
        path: { x: 0, y: 0, w: 10, h: 10 },
        write: { x: 0, y: 0, w: 10, h: 10 },
        program: { kind: 'rect', edges: [0, 0, 10, 10] },
        rgb: [1, 0, 0],
        alpha: 1,
        opacity: 1,
      }
      expect(() => packAnalyticSolids([{ ...validSolid, path: { x: 0, y: 0, w: Number.NaN, h: 10 } }])).toThrow(RangeError)
      expect(() => packAnalyticSolids([{ ...validSolid, write: { x: 0, y: 0, w: -5, h: 10 } }])).toThrow(RangeError)

      // planAnalyticSolidBatches rejects NaN targetArea and negative group.
      expect(() => planAnalyticSolidBatches([validSolid], Number.NaN)).toThrow(RangeError)
      expect(() => planAnalyticSolidBatches([validSolid], 0)).toThrow(RangeError)
      expect(() => planAnalyticSolidBatches([{ ...validSolid, group: -1 }], 10_000)).toThrow(RangeError)

      // acceptAnalyticGradientBatch enforces separable (fieldW, fieldH) invariant.
      expect(acceptAnalyticGradientBatch(makePackedGradient(50, 50, 7, 9), 1)).toBe(false)
      expect(acceptAnalyticGradientBatch(makePackedGradient(50, 50, 50, 1), 1)).toBe(true)
      expect(acceptAnalyticGradientBatch(makePackedGradient(50, 50, 1, 50), 1)).toBe(true)
      expect(acceptAnalyticGradientBatch(makePackedGradient(50, 50, 1, 1), 1)).toBe(true)
      expect(acceptAnalyticGradientBatch(makePackedGradient(50, 50, 50, 50), 1)).toBe(true)
    })
  })
})
