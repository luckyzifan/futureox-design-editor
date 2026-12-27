import { describe, expect, test, vi } from 'vitest'
import { blank, effect, node, paint, stroke, type Matrix } from '../model'
import { PageTranslation, isolatedOpaqueBoard, isolatedSrgbBoard } from './page-translation'
import type { InteractionProps } from './interaction-layers'
import { CpuTileWorkerPool, assembleCpuTilePixels, selectCpuTileWorkerCount } from './cpu-tile-worker-pool'
import { createRenderPolicy } from './render-policy'
import { computeLocalizedDocumentDamage, tileOutsideDamage } from './tile-damage-reuse'
import { compileEditOps } from './op-sync'
import { TileCache, calculateDynamicDensity, exactBucketScale, lodBucketScale, tilesCoverBounds, type RasterTile } from './tile-cache'
import { focusTilesDuringZoom } from './zoom-underlay'
import { TileFillScheduler, tileOverlapsViewport, tileViewportDistance, type TileFrameDriver } from './tile-scheduler'
import { PreparedCoverage, selectCoverageStack } from './coverage-stack'
import { SourceViewportPlanner, backingCoversSettledSource } from './source-viewport-plan'
import { DecodedImageCache } from './decoded-image-cache'
import { SceneImageHydration, type ImageContext, type ImageDecoder, type ImagePersistence } from './scene-image-hydration'
import type { GpuScene } from './gpu/types'

function makeBoardDoc(color = '#ffffff') {
  const doc = blank('Board test')
  const board = node('frame', 0, 0, 200, 200)
  const sibling = node('frame', 300, 0, 200, 200)
  for (const frame of [board, sibling]) {
    frame.blend = 'normal'
    frame.clip = true
    frame.opacity = 1
    frame.radii = [0, 0, 0, 0]
    frame.smoothing = 0
    frame.fills = [{ ...paint(color), visible: true, opacity: 1, blend: 'normal' }]
    doc.nodes[frame.id] = frame
  }
  doc.pages[0].children = [board.id, sibling.id]
  return { doc, board, sibling, pageId: doc.pages[0].id }
}

describe('#7831 page-translation.ts', () => {
  test('isolatedOpaqueBoard and isolatedSrgbBoard reject cornerRadius, smoothing, sideWeights/strokeWeights, and spatial', () => {
    // Baseline clean board passes
    const clean = makeBoardDoc()
    expect(isolatedOpaqueBoard(clean.doc, clean.doc.pages[0].children, clean.board.id)).toEqual({
      x: 0, y: 0, width: 200, height: 200,
    })

    // 1. cornerRadius > 0 while radii stays [0,0,0,0]
    const withCornerRadius = makeBoardDoc()
    withCornerRadius.board.cornerRadius = 12
    expect(isolatedOpaqueBoard(withCornerRadius.doc, withCornerRadius.doc.pages[0].children, withCornerRadius.board.id)).toBeUndefined()

    // 2. smoothing > 0 while radii stays [0,0,0,0]
    const withSmoothing = makeBoardDoc()
    withSmoothing.board.smoothing = 0.6
    expect(isolatedOpaqueBoard(withSmoothing.doc, withSmoothing.doc.pages[0].children, withSmoothing.board.id)).toBeUndefined()

    // 3a. stroke.sideWeights > 0 while stroke.width === 0
    const withSideWeights = makeBoardDoc()
    const sideStroke = stroke('#000000', 0)
    sideStroke.sideWeights = [0, 0, 4, 0]
    withSideWeights.board.strokes = [sideStroke]
    expect(isolatedOpaqueBoard(withSideWeights.doc, withSideWeights.doc.pages[0].children, withSideWeights.board.id)).toBeUndefined()

    // 3b. node.strokeWeights > 0 while stroke.width === 0
    const withNodeStrokeWeights = makeBoardDoc()
    withNodeStrokeWeights.board.strokes = [stroke('#000000', 0)]
    withNodeStrokeWeights.board.strokeWeights = [4, 0, 0, 0]
    expect(isolatedOpaqueBoard(withNodeStrokeWeights.doc, withNodeStrokeWeights.doc.pages[0].children, withNodeStrokeWeights.board.id)).toBeUndefined()

    // 4. node.spatial on both isolatedOpaqueBoard (allowSrgb=false) and isolatedSrgbBoard (allowSrgb=true)
    const withSpatial = makeBoardDoc()
    withSpatial.board.spatial = { perspective: { distance: 800, visible: true } }
    expect(isolatedOpaqueBoard(withSpatial.doc, withSpatial.doc.pages[0].children, withSpatial.board.id)).toBeUndefined()

    const withSrgbSpatial = makeBoardDoc('color(srgb 1 1 1 / 1)')
    expect(isolatedSrgbBoard(withSrgbSpatial.doc, withSrgbSpatial.pageId, withSrgbSpatial.board.id)).toEqual({
      x: 0, y: 0, width: 200, height: 200,
    })
    withSrgbSpatial.board.spatial = { perspective: { distance: 800, visible: true } }
    expect(isolatedSrgbBoard(withSrgbSpatial.doc, withSrgbSpatial.pageId, withSrgbSpatial.board.id)).toBeUndefined()

    // Negative control: explicit stroke.width = 4 stays rejected
    const explicitStroke = makeBoardDoc()
    explicitStroke.board.strokes = [stroke('#000000', 4)]
    expect(isolatedOpaqueBoard(explicitStroke.doc, explicitStroke.doc.pages[0].children, explicitStroke.board.id)).toBeUndefined()
  })

  test('PageTranslation.control.apply rejects sparse 6-element matrices and non-finite translations', () => {
    const doc = blank('Sparse matrix')
    const root = node('frame', 0, 0, 100, 100)
    doc.nodes[root.id] = root
    doc.pages[0].children = [root.id]
    const pt = new PageTranslation(vi.fn())
    const props: InteractionProps = {
      document: doc,
      selection: [root.id],
      active: true,
      epoch: 1,
      control: { current: null },
      onReady() {},
    }
    const tile = { key: 'page', serial: 1, gpuTile: 1, bytes: new Uint8Array(), x: -1, y: -1, width: 514, height: 514, zoom: 1 }
    expect(pt.prepare(props, doc.pages[0].id, doc, [{ tile, active: true, layer: 0 }], doc, true)).toBe(true)

    const sparse = [1, 0, 0, 1] as unknown as Matrix
    sparse.length = 6
    expect(pt.control.apply(doc, { [root.id]: { transform: sparse } })).toBeNull()
    expect(pt.control.apply(doc, { [root.id]: { transform: [1, 0, 0, 1, Number.NaN, 0] } })).toBeNull()
    expect(pt.control.apply(doc, { [root.id]: { transform: [1, 0, 0, 1, 10, 20] } })).toEqual({ x: 10, y: 20 })
  })
})

describe('#7831 cpu-tile-worker-pool.ts', () => {
  test('CpuTileWorkerPool constructor rejects NaN, non-positive, and non-integer maxWorkers or invalid timeoutMs', () => {
    const policy = createRenderPolicy(true)
    for (const badMax of [Number.NaN, 0, -1, 1.5, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(() => new CpuTileWorkerPool({
        maxWorkers: badMax,
        executionPolicy: policy,
        documentMemoryBytes: 64 * 1024 * 1024,
      })).toThrow(RangeError)
    }
    for (const badTimeout of [Number.NaN, 0, -10, Number.POSITIVE_INFINITY]) {
      expect(() => new CpuTileWorkerPool({
        maxWorkers: 2,
        executionPolicy: policy,
        documentMemoryBytes: 64 * 1024 * 1024,
        timeoutMs: badTimeout,
      })).toThrow(RangeError)
    }
    // Negative control: disabled flag returns 1
    expect(selectCpuTileWorkerCount({ hardwareConcurrency: 16, enabled: false })).toBe(1)
  })

  test('assembleCpuTilePixels rejects negative tile dimensions, zero dimensions, and non-finite origins', () => {
    expect(() => assembleCpuTilePixels(
      [{ x: 0, y: 0, width: -2, height: -2, bytes: new Uint8Array(16) }],
      4, 4,
    )).toThrow()
    expect(() => assembleCpuTilePixels(
      [{ x: 0, y: 0, width: 0, height: 2, bytes: new Uint8Array(0) }],
      4, 4,
    )).toThrow()
    expect(() => assembleCpuTilePixels(
      [{ x: 0, y: 0, width: 2, height: 2, bytes: new Uint8Array(16) }],
      4, 4, Number.NaN, 0,
    )).toThrow()
    expect(() => assembleCpuTilePixels(
      [{ x: 0, y: 0, width: 2, height: 2, bytes: new Uint8Array(16) }],
      4, 4, 0, Number.POSITIVE_INFINITY,
    )).toThrow()
    expect(() => assembleCpuTilePixels(
      [{ x: Number.NaN, y: 0, width: 2, height: 2, bytes: new Uint8Array(16) }],
      4, 4,
    )).toThrow()

    // Positive control: valid 2x2 tile copies exact RGBA bytes
    const bytes = new Uint8Array(16).fill(42)
    const assembled = assembleCpuTilePixels([{ x: 0, y: 0, width: 2, height: 2, bytes }], 2, 2)
    expect(assembled).toEqual(bytes)
  })
})

describe('#7831 tile-damage-reuse.ts', () => {
  test('computeLocalizedDocumentDamage fails closed to null on NaN effect radius, spread, offset, or text fontSize', () => {
    const makePair = (mutate: (n: ReturnType<typeof node>) => void) => {
      const before = blank('Damage test')
      const rect = node('rectangle', 100, 100, 80, 80)
      mutate(rect)
      before.nodes[rect.id] = rect
      before.pages[0].children = [rect.id]
      const after = structuredClone(before)
      after.nodes[rect.id].transform = [1, 0, 0, 1, 120, 100]
      return { before, after, pageId: before.pages[0].id }
    }

    const nanRadius = makePair(n => {
      const fx = effect('blur')
      fx.radius = Number.NaN
      n.effects = [fx]
    })
    expect(computeLocalizedDocumentDamage(nanRadius.before, nanRadius.after, nanRadius.pageId)).toBeNull()

    const nanSpread = makePair(n => {
      const fx = effect('shadow')
      fx.spread = Number.NaN
      n.effects = [fx]
    })
    expect(computeLocalizedDocumentDamage(nanSpread.before, nanSpread.after, nanSpread.pageId)).toBeNull()

    const nanOffset = makePair(n => {
      const fx = effect('shadow')
      fx.x = Number.NaN
      n.effects = [fx]
    })
    expect(computeLocalizedDocumentDamage(nanOffset.before, nanOffset.after, nanOffset.pageId)).toBeNull()

    const finiteBlur = makePair(n => {
      const fx = effect('blur')
      fx.radius = 8
      n.effects = [fx]
    })
    expect(computeLocalizedDocumentDamage(finiteBlur.before, finiteBlur.after, finiteBlur.pageId)).not.toBeNull()

    // Negative control: tileOutsideDamage rejects NaN damage conservatively
    expect(tileOutsideDamage(
      { x: 0, y: 0, width: 514, height: 514, zoom: 1, gutter: 1 },
      { x: Number.NaN, y: 0, width: 100, height: 100 },
    )).toBe(false)
  })
})

describe('#7831 op-sync.ts', () => {
  test('compileEditOps refuses destructive resize/setOpacity/blend scalar ops for non-finite width, height, or opacity', () => {
    const before = blank('OpSync NaN')
    const rect = node('rectangle', 0, 0, 100, 100)
    before.nodes[rect.id] = rect
    before.pages[0].children = [rect.id]

    const nanWidth = structuredClone(before)
    nanWidth.nodes[rect.id].width = Number.NaN
    const compiledWidth = compileEditOps(before, nanWidth)
    expect(compiledWidth.mode === 'replace' || (compiledWidth.mode === 'ops' && compiledWidth.ops.every(op => op.type === 'updateNodeContent'))).toBe(true)

    const nanHeight = structuredClone(before)
    nanHeight.nodes[rect.id].height = Number.POSITIVE_INFINITY
    const compiledHeight = compileEditOps(before, nanHeight)
    expect(compiledHeight.mode === 'replace' || (compiledHeight.mode === 'ops' && compiledHeight.ops.every(op => op.type === 'updateNodeContent'))).toBe(true)

    const nanOpacity = structuredClone(before)
    nanOpacity.nodes[rect.id].opacity = Number.NaN
    const compiledOpacity = compileEditOps(before, nanOpacity)
    expect(compiledOpacity.mode === 'replace' || (compiledOpacity.mode === 'ops' && compiledOpacity.ops.every(op => op.type === 'updateNodeContent'))).toBe(true)

    // Negative control: NaN transform also avoids setTransform
    const nanTransform = structuredClone(before)
    nanTransform.nodes[rect.id].transform = [1, 0, 0, 1, Number.NaN, 0]
    const compiledTransform = compileEditOps(before, nanTransform)
    expect(compiledTransform.mode === 'replace' || (compiledTransform.mode === 'ops' && compiledTransform.ops.every(op => op.type === 'updateNodeContent'))).toBe(true)

    // Positive control: finite width/opacity still emit scalar ops
    const validEdit = structuredClone(before)
    validEdit.nodes[rect.id].width = 160
    validEdit.nodes[rect.id].opacity = 0.5
    expect(compileEditOps(before, validEdit)).toEqual({
      mode: 'ops',
      ops: [
        { type: 'setOpacity', id: rect.id, opacity: 0.5 },
        { type: 'resize', id: rect.id, width: 160, height: 100 },
      ],
    })
  })
})

describe('#7951 tile-cache.ts & zoom-underlay.ts', () => {
  test('TileCache.set rejects NaN/negative/non-finite bytes and preserves strict LRU byte eviction', () => {
    expect(() => new TileCache(Number.NaN)).toThrow(RangeError)
    expect(() => new TileCache(-1)).toThrow(RangeError)

    const cache = new TileCache<string>(100)
    expect(() => cache.set('k1', 'v1', Number.NaN)).toThrow(RangeError)
    expect(() => cache.set('neg', 'v0', -500)).toThrow(RangeError)
    expect(() => cache.set('inf', 'v0', Number.POSITIVE_INFINITY)).toThrow(RangeError)
    expect(cache.bytes).toBe(0)
    expect(cache.size).toBe(0)

    cache.set('k2', 'v2', 80)
    cache.set('k3', 'v3', 80)
    expect(cache.bytes).toBe(80)
    expect(cache.size).toBe(1)
    expect(cache.get('k2')).toBeUndefined()
    expect(cache.get('k3')).toBe('v3')
  })

  test('calculateDynamicDensity rejects non-positive/non-finite viewports and exactBucketScale never overflows to Infinity', () => {
    expect(() => calculateDynamicDensity(2, { width: -1000, height: 1000 }, 256)).toThrow(/viewport/i)
    expect(() => calculateDynamicDensity(2, { width: 1000, height: 0 }, 256)).toThrow(/viewport/i)
    expect(() => calculateDynamicDensity(2, { width: Number.NaN, height: 1000 }, 256)).toThrow(/viewport/i)
    expect(calculateDynamicDensity(2, { width: 1000, height: 1000 }, 256)).toBe(2)

    const maxBucket = exactBucketScale(Number.MAX_VALUE)
    expect(Number.isFinite(maxBucket)).toBe(true)
    expect(maxBucket).toBe(Number.MAX_VALUE)
    // Negative control: lodBucketScale subnormal does not underflow to 0
    expect(lodBucketScale(1e-323)).toBe(1e-323)
  })

  test('focusTilesDuringZoom guards NaN/non-finite options.side and options.maxTiles instead of collapsing to []', () => {
    const prev = { x: 0, y: 0, zoom: 1 }
    const next = { x: -200, y: -150, zoom: 2 }
    const size = { width: 800, height: 600 }
    const tiles: RasterTile[] = [
      { key: 't0', x: -1, y: -1, width: 514, height: 514, zoom: 2, gutter: 1 },
      { key: 't1', x: 511, y: -1, width: 514, height: 514, zoom: 2, gutter: 1 },
    ]
    const baseline = focusTilesDuringZoom(tiles, next, prev, size)
    expect(baseline.length).toBeGreaterThan(0)
    expect(focusTilesDuringZoom(tiles, next, prev, size, { side: Number.NaN })).toEqual(baseline)
    expect(focusTilesDuringZoom(tiles, next, prev, size, { maxTiles: Number.NaN })).toEqual(baseline)
    expect(focusTilesDuringZoom(tiles, next, prev, size, { side: Number.POSITIVE_INFINITY, maxTiles: Number.NEGATIVE_INFINITY })).toEqual(baseline)
  })
})

describe('#7969 tile-scheduler.ts, coverage-stack.ts, source-viewport-plan.ts, scene-image-hydration.ts', () => {
  test('tileOverlapsViewport and tileViewportDistance respect tile.gutter', () => {
    const viewport = { x: 0, y: 0, width: 100, height: 100 }
    const touchGutter2: RasterTile = { key: 't-g2', x: -254, y: 0, width: 256, height: 256, zoom: 1, gutter: 2 }
    expect(tileOverlapsViewport(touchGutter2, viewport)).toBe(false)
    expect(tileViewportDistance(touchGutter2, viewport)).toBe(0)

    const gapGutter2: RasterTile = { key: 't-g2-gap', x: -255, y: 0, width: 256, height: 256, zoom: 1, gutter: 2 }
    expect(tileOverlapsViewport(gapGutter2, viewport)).toBe(false)
    expect(tileViewportDistance(gapGutter2, viewport)).toBe(1)

    const gutter0Overlap: RasterTile = { key: 't-g0', x: -255, y: 0, width: 256, height: 256, zoom: 1, gutter: 0 }
    expect(tileOverlapsViewport(gutter0Overlap, viewport)).toBe(true)

    const emptyCore: RasterTile = { key: 't-empty', x: 10, y: 10, width: 4, height: 4, zoom: 1, gutter: 2 }
    expect(tileOverlapsViewport(emptyCore, viewport)).toBe(false)
  })

  test('overlapping TileFillScheduler.fill() cancels the prior scheduled frame and settles the prior Promise', async () => {
    let cancelledFrames = 0
    const callbacks: Array<() => void> = []
    const driver: TileFrameDriver = {
      scheduleFrame(cb) {
        callbacks.push(cb)
        return () => {
          cancelledFrames++
          const idx = callbacks.indexOf(cb)
          if (idx >= 0) callbacks.splice(idx, 1)
        }
      },
    }
    const submitted: string[] = []
    const viewport = { x: 0, y: 0, width: 100, height: 100 }
    const off1: RasterTile = { key: 'off1', x: 500, y: 0, width: 514, height: 514, zoom: 1, gutter: 1 }
    const off2: RasterTile = { key: 'off2', x: 1100, y: 0, width: 514, height: 514, zoom: 1, gutter: 1 }
    const off3: RasterTile = { key: 'off3', x: 1700, y: 0, width: 514, height: 514, zoom: 1, gutter: 1 }

    const scheduler = new TileFillScheduler({
      submit: tiles => { submitted.push(...tiles.map(t => t.key)) },
      viewport,
      driver,
      budget: { tileRenderBudget: 1, timeBudgetMs: 16 },
    })

    let firstResolved = false
    const first = scheduler.fill([off1, off2]).then(() => { firstResolved = true })
    for (let i = 0; i < 6; i++) await Promise.resolve()
    expect(submitted).toEqual(['off1'])
    expect(callbacks.length).toBe(1)
    expect(firstResolved).toBe(false)

    // Supersede while Frame 2 is still pending
    const second = scheduler.fill([off3])
    await first
    expect(firstResolved).toBe(true)
    expect(cancelledFrames).toBe(1)
    expect(callbacks.length).toBe(0)

    await second
    expect(submitted).toEqual(['off1', 'off3'])
  })

  test('overlapping TileFillScheduler.fill() while async submit is in flight isolates the replacement fill from stale completions', async () => {
    let resolveFirstSubmit!: () => void
    const submitted: string[] = []
    let callCount = 0
    const viewport = { x: 0, y: 0, width: 100, height: 100 }
    const tileA: RasterTile = { key: 'a', x: 0, y: 0, width: 514, height: 514, zoom: 1, gutter: 1 }
    const tileB: RasterTile = { key: 'b', x: 600, y: 0, width: 514, height: 514, zoom: 1, gutter: 1 }
    const tileC: RasterTile = { key: 'c', x: 1200, y: 0, width: 514, height: 514, zoom: 1, gutter: 1 }

    const scheduler = new TileFillScheduler({
      submit: tiles => {
        submitted.push(...tiles.map(t => t.key))
        callCount++
        if (callCount === 1) {
          return new Promise<void>(resolve => { resolveFirstSubmit = resolve })
        }
      },
      viewport,
      budget: { tileRenderBudget: 4, timeBudgetMs: 16 },
    })

    const first = scheduler.fill([tileA, tileB])
    const second = scheduler.fill([tileC])
    await first
    resolveFirstSubmit()
    await second
    expect(submitted).toEqual(['a', 'c'])
  })

  test('PreparedCoverage.covers, tilesCoverBounds, and selectCoverageStack reject empty/zero/negative bounds', () => {
    const empty = new PreparedCoverage()
    expect(empty.covers({ x: 0, y: 0, width: 100, height: 0 })).toBe(false)
    expect(empty.covers({ x: 0, y: 0, width: 100, height: -50 })).toBe(false)
    expect(empty.covers({ x: 0, y: 0, width: 0, height: 100 })).toBe(false)
    expect(empty.covers({ x: 0, y: 0, width: -10, height: 100 })).toBe(false)
    expect(tilesCoverBounds([], { x: 0, y: 0, width: 100, height: 0 })).toBe(false)
    expect(tilesCoverBounds([], { x: 0, y: 0, width: 100, height: -50 })).toBe(false)

    const spanning: RasterTile = { key: 'span', x: -10, y: -10, width: 200, height: 200, zoom: 1, gutter: 0 }
    expect(new PreparedCoverage([spanning]).covers({ x: 0, y: 0, width: 100, height: 0 })).toBe(false)
    expect(new PreparedCoverage([spanning]).covers({ x: 0, y: 0, width: 100, height: -50 })).toBe(false)
    expect(tilesCoverBounds([spanning], { x: 0, y: 0, width: 100, height: 0 })).toBe(false)

    expect(selectCoverageStack([], { x: 0, y: 0, zoom: 1 }, { width: 100, height: 0 })).toBeUndefined()
    expect(selectCoverageStack([], { x: 0, y: 0, zoom: 1 }, { width: 100, height: -50 })).toBeUndefined()
    expect(selectCoverageStack([], { x: 0, y: 0, zoom: 1 }, { width: 0, height: 100 })).toBeUndefined()
  })

  test('SourceViewportPlanner does not reuse stale pan plans across Pan -> Idle -> Zoom-In and backingCoversSettledSource rejects negative zoom', () => {
    const planner = new SourceViewportPlanner('figmaSubpixel', true, true)
    planner.plan({ x: 0, y: 0, zoom: 2 }, 1, 800, 600, true)
    const panPlanAtB = planner.plan({ x: -100, y: 0, zoom: 2 }, 1, 800, 600, true)
    planner.plan({ x: 0, y: 0, zoom: 1 }, 1, 800, 600, false)
    const zoomInPlanAtB = planner.plan({ x: -100, y: 0, zoom: 2 }, 1, 800, 600, true)
    expect(zoomInPlanAtB).not.toBe(panPlanAtB)

    const negBacking = {
      view: { x: 0, y: 0, zoom: -1 },
      width: 800,
      height: 600,
      dpr: 1,
      ids: [1],
      interaction: false,
      preview: false,
    }
    expect(backingCoversSettledSource(negBacking, { view: { x: 0, y: 0, zoom: -2 }, width: 800, height: 600 }, 1)).toBe(false)
    const posBacking = {
      view: { x: 0, y: 0, zoom: 1 },
      width: 800,
      height: 600,
      dpr: 1,
      ids: [1],
      interaction: false,
      preview: false,
    }
    expect(backingCoversSettledSource(posBacking, { view: { x: 0, y: 0, zoom: 2 }, width: 800, height: 600 }, 1)).toBe(true)
  })

  test('SceneImageHydration isolates transient per-URI persistence.key throws instead of poisoning future hydration', async () => {
    const uri1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    const uri2 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
    const uri3 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
    const makeScene = (uris: string[]): GpuScene => ({
      width: 100,
      height: 100,
      view: { x: 0, y: 0, zoom: 1 },
      pageId: 'page-1',
      nodes: Object.fromEntries(uris.map((u, idx) => [
        `n${idx}`,
        {
          id: `n${idx}`,
          kind: 'rectangle',
          transform: [1, 0, 0, 1, 0, 0],
          width: 10,
          height: 10,
          visible: true,
          opacity: 1,
          blend: 'normal',
          clip: false,
          mask: false,
          children: [],
          fills: [{ kind: 'image', image: u, visible: true, opacity: 1, blend: 'normal', color: '#000000', angle: 0, stops: [], fit: 'cover' }],
          strokes: [],
          effects: [],
          radii: [0, 0, 0, 0],
        },
      ])),
      roots: uris.map((_, idx) => `n${idx}`),
    } as unknown as GpuScene)

    const imgRecord = { width: 1, height: 1, data: new Uint8Array([255, 0, 0, 255]) }
    const keyCalls: string[] = []
    const persistence: ImagePersistence = {
      key: vi.fn(async (uri: string) => {
        keyCalls.push(uri)
        if (uri === uri1) throw new Error('transient key error')
        return `k:${uri.slice(-16)}`
      }),
      read: vi.fn(async () => imgRecord),
      write: vi.fn(),
    }
    const cache = new DecodedImageCache()
    const context: ImageContext = {
      kernel: {} as ImageDecoder,
      scope: 'test-scope',
      settings: 'sdr',
    }
    const hydration = new SceneImageHydration(cache, context, persistence, () => true)
    await hydration.hydrate(makeScene([uri1, uri2]))
    expect(keyCalls).toEqual([uri1, uri2])
    expect(cache.get('test-scope', `b:${uri2}`)).toBe(imgRecord)

    // Subsequent hydrate() call on the same instance must still work!
    await hydration.hydrate(makeScene([uri3]))
    expect(keyCalls).toEqual([uri1, uri2, uri3])
    expect(cache.get('test-scope', `b:${uri3}`)).toBe(imgRecord)

    // Negative control: resolving to undefined (storage-unavailable sentinel) still disables further queries
    const unavailKey = vi.fn(async () => undefined)
    const unavailHydration = new SceneImageHydration(
      new DecodedImageCache(),
      context,
      { key: unavailKey, read: vi.fn(async () => imgRecord), write: vi.fn() },
      () => true,
    )
    await unavailHydration.hydrate(makeScene([uri1, uri2]))
    await unavailHydration.hydrate(makeScene([uri3]))
    expect(unavailKey).toHaveBeenCalledTimes(1)
  })
})
