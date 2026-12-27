import { describe, expect, test, vi } from 'vitest'
import type { DesktopBridge, DesktopFont, DesktopFontData } from '../desktop'
import type { DesignDocument, ImageAdjust } from '../model'
import * as resourceBudget from '../resource-budget'
import { nativePanBackingCovers } from './camera-reprojection'
import { continuousZoomInScale } from './continuous-zoom-scale'
import {
  ANALYTIC_SOLID_LIMIT,
  acceptAnalyticGradientBatch,
  analyticGradientLeaf,
  packAnalyticGradients,
  planAnalyticSolidBatches,
  type AnalyticSolid,
} from './gpu/analytic-solid-batch'
import {
  clipSegmentToViewport,
  clippedScreenEdgesPath,
  crispOutlinePath,
  crispScreenOutlinePath,
  crispSegmentPath,
  overlayVertices,
} from './gpu/canvas-overlay'
import {
  adjustLinearPremultiplied,
  adjustRgba8Premultiplied,
  applyImageAdjust,
  imageAdjustTag,
} from './gpu/image-adjust'
import { packImageAdjustUniforms } from './gpu/image-adjust-shader'
import { ResourceLedger } from './gpu/resource-ledger'
import type { GpuNode } from './gpu/types'
import {
  createDesktopHostFontSource,
  decodeHostFontPayload,
  extractSketchSourceFontNames,
} from './host-font-resolver'
import type { ResidentAcknowledgement } from './resident-presentation'

const baseAdjust = (partial: Partial<ImageAdjust>): ImageAdjust => ({
  exposure: 0,
  contrast: 0,
  temperature: 0,
  tint: 0,
  highlights: 0,
  shadows: 0,
  color: 0,
  highlightShadowThreshold: 0.5,
  ...partial,
})

describe('Issue #7987: GPU resource ledger, continuous zoom scale, and pan backing guards', () => {
  type Tex = { id: number; bytes: number }
  type Surf = { texture: Tex }

  test('duplicate chargeTracked is idempotent and leaves zero leaked bytes after discharge', () => {
    const ledger = new ResourceLedger<Tex, Surf>()
    const t1 = { id: 1, bytes: 1000 }
    ledger.chargeTracked(t1, 'atlas')
    ledger.chargeTracked(t1, 'atlas')
    ledger.chargeTracked(t1, 'image')

    const during = ledger.sample()
    expect(during.chargedBytes).toBe(1000)
    expect(during.classes.atlas).toBe(1000)
    expect(during.classes.image).toBe(0)
    expect(during.life.active).toBe(1000)

    ledger.dischargeTracked(t1, undefined)
    const after = ledger.sample()
    expect(after.chargedBytes).toBe(0)
    expect(after.classes.atlas).toBe(0)
    expect(after.life.active).toBe(0)
    expect(after.life['retired-pending-completion']).toBe(0)
    expect(after.life.reclaimable).toBe(0)
    expect(after.life['epoch-unknown']).toBe(0)
  })

  test('park -> noteCompletion -> unpark/discharge with undefined or stale epoch never drives life buckets negative', () => {
    const ledger = new ResourceLedger<Tex, Surf>()
    const t2 = { id: 2, bytes: 500 }
    const t3 = { id: 3, bytes: 300 }
    const t4 = { id: 4, bytes: 200 }
    ledger.chargeTracked(t2, 'surface')
    ledger.chargeTracked(t3, 'surface')
    ledger.chargeTracked(t4, 'surface')

    ledger.park(t2, 5, 2)
    ledger.park(t3, 6, 2)
    ledger.park(t4, 7, 2)
    expect(ledger.lifeBytes.active).toBe(0)
    expect(ledger.lifeBytes['retired-pending-completion']).toBe(1000)
    expect(ledger.lifeBytes.reclaimable).toBe(0)

    ledger.noteCompletion(10)
    expect(ledger.lifeBytes['retired-pending-completion']).toBe(0)
    expect(ledger.lifeBytes.reclaimable).toBe(1000)

    // Unpark with omitted completion proof must deduct from reclaimable, not pending.
    ledger.unpark(t2, undefined)
    expect(ledger.lifeBytes['retired-pending-completion']).toBe(0)
    expect(ledger.lifeBytes.reclaimable).toBe(500)
    expect(ledger.lifeBytes.active).toBe(500)

    // Discharge with omitted completion proof also deducts from reclaimable cleanly.
    ledger.dischargeTracked(t3, undefined)
    expect(ledger.lifeBytes['retired-pending-completion']).toBe(0)
    expect(ledger.lifeBytes.reclaimable).toBe(200)
    expect(ledger.lifeBytes.active).toBe(500)
    expect(ledger.bytes).toBe(700)

    // Out-of-order / regressed completion proof also stays monotonic and non-negative.
    ledger.unpark(t4, 3)
    expect(ledger.lifeBytes['retired-pending-completion']).toBe(0)
    expect(ledger.lifeBytes.reclaimable).toBe(0)
    expect(ledger.lifeBytes.active).toBe(700)

    // Parking at an already-completed epoch with undefined completed goes directly to reclaimable.
    ledger.park(t2, 8, undefined)
    expect(ledger.lifeBytes.reclaimable).toBe(500)
    expect(ledger.lifeBytes['retired-pending-completion']).toBe(0)
    ledger.dischargeTracked(t2, undefined)
    ledger.dischargeTracked(t4, undefined)
    expect(ledger.sample().life).toEqual({
      active: 0,
      'retired-pending-completion': 0,
      reclaimable: 0,
      'epoch-unknown': 0,
    })
    expect(ledger.bytes).toBe(0)
  })

  test('continuousZoomInScale never returns a held scale exceeding motionScale or native', () => {
    const result = continuousZoomInScale(1, 2, 1.5, 2.3)
    expect(result).toBeLessThanOrEqual(1.5)
    expect(result).toBeLessThanOrEqual(2)
    expect(result).toBeGreaterThan(1)

    expect(continuousZoomInScale(1, 2, 2, 2.3)).toBeLessThanOrEqual(2)
    expect(continuousZoomInScale(1, 4, 2.5, 3)).toBeLessThanOrEqual(2.5)
    expect(continuousZoomInScale(1, 4, 2.5, Number.POSITIVE_INFINITY)).toBeLessThanOrEqual(2.5)
    expect(continuousZoomInScale(1, 4, 2.5, Number.NaN)).toBeLessThanOrEqual(2.5)
    // Valid held scale within min(motionScale, native) and preview ratio is still reused.
    expect(continuousZoomInScale(1, 2, 1.5, 1.4)).toBe(1.4)
  })

  test('nativePanBackingCovers fails closed for non-positive or non-finite dpr, viewport, backing, or zoom', () => {
    const validBacking: ResidentAcknowledgement = {
      presentationId: 'pan-1',
      panBacking: true,
      preview: false,
      interaction: false,
      view: { x: 100, y: 100, zoom: 1 },
      width: 400,
      height: 300,
      dpr: 2,
      ids: [1],
    }
    expect(nativePanBackingCovers(validBacking, { x: 50, y: 50, zoom: 1 }, 100, 100, 2)).toBe(true)

    // Zero / negative / non-finite DPR
    for (const badDpr of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(
        nativePanBackingCovers({ ...validBacking, dpr: badDpr }, { x: 50, y: 50, zoom: 1 }, 100, 100, badDpr),
      ).toBe(false)
    }

    // Zero / negative / non-finite viewport dimensions
    for (const [w, h] of [
      [0, 100],
      [100, 0],
      [-100, -100],
      [Number.NaN, 100],
      [100, Number.POSITIVE_INFINITY],
    ]) {
      expect(nativePanBackingCovers(validBacking, { x: 50, y: 50, zoom: 1 }, w, h, 2)).toBe(false)
    }

    // Zero / negative / non-finite backing size or zoom
    expect(nativePanBackingCovers({ ...validBacking, width: 0 }, { x: 50, y: 50, zoom: 1 }, 100, 100, 2)).toBe(false)
    expect(
      nativePanBackingCovers(
        { ...validBacking, view: { x: 100, y: 100, zoom: 0 } },
        { x: 50, y: 50, zoom: 0 },
        100,
        100,
        2,
      ),
    ).toBe(false)
    expect(
      nativePanBackingCovers(
        { ...validBacking, view: { x: 100, y: 100, zoom: Number.POSITIVE_INFINITY } },
        { x: 50, y: 50, zoom: Number.POSITIVE_INFINITY },
        100,
        100,
        2,
      ),
    ).toBe(false)
  })
})

describe('Issue #8013: image-adjust, canvas-overlay, analytic-solid-batch, and host-font-resolver', () => {
  test('imageAdjustTag includes detail, vignette, and brightness without colliding distinct adjustments', () => {
    const a = baseAdjust({ detail: 0.8, vignette: 0.5, brightness: 0.4 })
    const b = baseAdjust({ detail: -0.6, vignette: 0.1, brightness: -0.3 })
    expect(imageAdjustTag(a)).not.toBe(imageAdjustTag(b))
    expect(imageAdjustTag(baseAdjust({ detail: 0.25 }))).not.toBe(imageAdjustTag(baseAdjust({})))
    expect(imageAdjustTag(baseAdjust({ vignette: 0.25 }))).not.toBe(imageAdjustTag(baseAdjust({})))
    expect(imageAdjustTag(baseAdjust({ brightness: 0.25 }))).not.toBe(imageAdjustTag(baseAdjust({})))
    expect(imageAdjustTag(baseAdjust({ detail: 0, vignette: 0, brightness: 0 }))).toBe(
      imageAdjustTag(baseAdjust({})),
    )
  })

  test('image-adjust clamps negative, >1, and non-finite highlightShadowThreshold without NaN pollution', () => {
    for (const threshold of [-0.2, -10, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const adj = baseAdjust({ exposure: 0.2, highlights: 0.4, shadows: 0.3, highlightShadowThreshold: threshold })
      const srgb = applyImageAdjust([0.5, 0.4, 0.3], adj, false)
      const linear = applyImageAdjust([0.5, 0.4, 0.3], adj, true)
      expect(srgb.every(Number.isFinite)).toBe(true)
      expect(linear.every(Number.isFinite)).toBe(true)

      const floats = adjustLinearPremultiplied(new Float32Array([0.5, 0.4, 0.3, 1]), adj, true)
      expect(Array.from(floats).every(Number.isFinite)).toBe(true)

      const bytes = adjustRgba8Premultiplied(new Uint8Array([128, 100, 80, 255]), adj)
      expect(bytes[0]).toBeGreaterThan(0)
      expect(bytes[1]).toBeGreaterThan(0)
      expect(bytes[2]).toBeGreaterThan(0)
      expect(bytes[3]).toBe(255)

      const uniforms = packImageAdjustUniforms(adj, false)
      expect(Array.from(uniforms).every(Number.isFinite)).toBe(true)
    }
  })

  test('canvas-overlay returns null/empty for collapsed 0x0 viewports and non-finite zoom, and parses 1.0 alpha and #rgb colors', () => {
    expect(clipSegmentToViewport({ x: 0, y: 0 }, { x: 100, y: 100 }, 0, 0)).toBeNull()
    expect(clipSegmentToViewport({ x: 0, y: 0 }, { x: 100, y: 100 }, -10, 100)).toBeNull()
    expect(clipSegmentToViewport({ x: 0, y: 0 }, { x: 100, y: 100 }, Number.NaN, 100)).toBeNull()

    const corners = [
      { x: 0, y: 0 },
      { x: 2000, y: 0 },
      { x: 2000, y: 2000 },
      { x: 0, y: 2000 },
    ]
    const collapsed = overlayVertices(
      {
        pixelGrid: true,
        selection: { corners, handles: true, chrome: 'component-set' },
        measurements: [{ from: { x: 0, y: 0 }, to: { x: 2000, y: 0 }, axis: 'horizontal', dash: true }],
      },
      { x: 0, y: 0, zoom: 256 },
      0,
      0,
    )
    expect(collapsed.length).toBe(0)

    const infiniteZoom = { x: 0, y: 0, zoom: Number.POSITIVE_INFINITY }
    expect(crispScreenOutlinePath(corners, infiniteZoom, 800, 600, 1)).toBe('')
    expect(clippedScreenEdgesPath(corners, infiniteZoom, 800, 600)).toBe('')
    expect(crispOutlinePath(corners, infiniteZoom, 1)).toBe('')
    expect(crispSegmentPath({ x: 0, y: 0 }, { x: 10, y: 0 }, infiniteZoom, 1)).toBe('')
    expect(overlayVertices({ pixelGrid: true, selection: { corners, handles: true } }, infiniteZoom, 800, 600).length).toBe(0)

    // rgba(..., 1.0) and 3-digit #0f0 resolve to pure green instead of falling back to red.
    for (const measureColor of ['rgba(0, 255, 0, 1.0)', 'rgba(0, 255, 0, 1.00)', '#0f0', '#0f0f']) {
      const verts = overlayVertices(
        {
          pixelGrid: false,
          crispMeasurements: true,
          measureColor,
          measurements: [{ from: { x: 10, y: 20 }, to: { x: 40, y: 20 }, axis: 'horizontal', tick: false }],
        },
        { x: 0, y: 0, zoom: 1 },
        200,
        200,
      )
      expect(verts.length).toBe(6 * 8)
      expect([verts[2], verts[3], verts[4], verts[5]]).toEqual([0, 1, 0, 1])
    }
  })

  test('acceptAnalyticGradientBatch validates rects, base color, and stops; planAnalyticSolidBatches rejects over-limit atoms', () => {
    const rect = { x: 0, y: 0, w: 4, h: 4 }
    const node: GpuNode = {
      id: 'g0',
      rect,
      size: [4, 4],
      matrix: [1, 0, 0, 1, 0, 0],
      inverse: [1, 0, 0, 1, 0, 0],
      fill: { count: 3, area: { first: 0, count: 4 }, rect, sampleCount: 4, rule: 'nonzero' },
      fills: [
        {
          kind: 'linear',
          color: '#3478ab',
          opacity: 1,
          visible: true,
          blend: 'normal',
          angle: 0,
          stops: [
            { offset: 0, color: '#112233' },
            { offset: 1, color: '#445566' },
          ],
        },
      ],
      strokes: [],
      effects: [],
      children: [],
      opacity: 1,
      blend: 'normal',
    } as unknown as GpuNode

    const values = new Float32Array(64).map((_, index) => (index % 4 === 2 ? 0.5 : index % 4 === 1 ? 1 : 0))
    const item = analyticGradientLeaf(
      node,
      { x: 0, y: 0, w: 64, h: 16 },
      8,
      () => [0.2, 0.4, 0.6],
      () => 1,
      () => ({ width: 4, height: 4, values }),
    )
    expect(item).toBeDefined()
    const valid = packAnalyticGradients([item as AnalyticSolid])
    expect(acceptAnalyticGradientBatch(valid, 1)).toBe(true)

    const mutations: Array<[string, number, number]> = [
      ['path.x NaN', 0, Number.NaN],
      ['path.w zero', 2, 0],
      ['node.y Infinity', 13, Number.POSITIVE_INFINITY],
      ['write.x NaN', 17, Number.NaN],
      ['write.h negative', 20, -4],
      ['base.alpha negative', 27, -5],
      ['base.r > 1', 28, 1.5],
      ['stop[0].offset NaN', 32, Number.NaN],
      ['stop[0].r Infinity', 33, Number.POSITIVE_INFINITY],
      ['stop[0].alpha negative', 36, -0.1],
      ['stop[1].offset < stop[0].offset', 40, 0],
    ]
    for (const [label, index, badValue] of mutations) {
      const copy = new Float32Array(valid)
      if (label === 'stop[1].offset < stop[0].offset') {
        copy[32] = 0.8
        copy[40] = 0.2
      } else {
        copy[index] = badValue
      }
      expect(acceptAnalyticGradientBatch(copy, 1), label).toBe(false)
    }

    const grouped: AnalyticSolid[] = Array.from({ length: 5 }, (_, i) => ({
      path: { x: i * 10, y: 0, w: 2, h: 2 },
      write: { x: i * 10, y: 0, w: 2, h: 2 },
      program: { kind: 'area', first: 0, count: 4 },
      rgb: [0.2, 0.4, 0.6],
      alpha: 1,
      opacity: 1,
      group: 1,
    }))
    expect(() => planAnalyticSolidBatches(grouped, 1000, 3)).toThrow(RangeError)
    // Also rejects over-limit group when unionArea triggers fullPass branch.
    expect(() => planAnalyticSolidBatches(grouped, 4, 3)).toThrow(RangeError)
    expect(() => planAnalyticSolidBatches(grouped, 1000, 0)).toThrow(RangeError)
    expect(() => planAnalyticSolidBatches(grouped, 1000, ANALYTIC_SOLID_LIMIT + 1)).toThrow(RangeError)
    expect(planAnalyticSolidBatches(grouped, 1000, 5)).toHaveLength(1)
  })

  test('host-font-resolver resolves 2-3 char CJK/Latin font names, keeps fontSources.fallbacks, counts UTF-8 bytes, and skips oversized fonts without breaking', async () => {
    const doc = {
      id: 'short-font-doc',
      designSystem: {
        fontSources: {
          n1: { style: '宋体', runs: { '0': '黑体', '1': 'DIN' }, fallbacks: ['楷体'] },
          n2: { fallbacks: ['DIN-Bold'] },
        },
      },
      nodes: {},
    } as unknown as DesignDocument

    expect(extractSketchSourceFontNames(doc)).toEqual(['DIN', 'DIN-Bold', '宋体', '楷体', '黑体'])

    const fonts: DesktopFont[] = [
      { id: 'f-song', family: '宋体', style: 'Regular', postscript: 'Songti', index: 0, sourceIndex: 0 },
      { id: 'f-hei', family: '黑体', style: 'Regular', postscript: 'Heiti', index: 0, sourceIndex: 0 },
      { id: 'f-kai', family: '楷体', style: 'Regular', postscript: 'Kaiti', index: 0, sourceIndex: 0 },
      { id: 'f-din', family: 'DIN', style: 'Regular', postscript: 'DIN-Regular', index: 0, sourceIndex: 0 },
      { id: 'f-din-bold', family: 'DIN', style: 'Bold', postscript: 'DIN-BoldFace', index: 0, sourceIndex: 0 },
    ]
    const makeBridge = (dataById: Record<string, string>): NonNullable<DesktopBridge['fonts']> => ({
      async list() {
        return { status: 'ok', fonts, truncated: false, skippedCollections: 0 }
      },
      async read({ id }) {
        const font = fonts.find((entry) => entry.id === id)
        if (!font || !dataById[id]) return { status: 'error', code: 'FONT_NOT_FOUND', message: 'missing' }
        return {
          status: 'ok',
          font,
          data: dataById[id],
          index: 0,
          sourceIndex: 0,
          extracted: false,
        } satisfies { status: 'ok' } & DesktopFontData
      },
    })

    const resolvedJson = await createDesktopHostFontSource(
      makeBridge({
        'f-song': 'QUJDRA==',
        'f-hei': 'QUJDRA==',
        'f-kai': 'QUJDRA==',
        'f-din': 'QUJDRA==',
        'f-din-bold': 'QUJDRA==',
      }),
    )(JSON.stringify(doc), doc)
    expect(typeof resolvedJson).toBe('string')
    const resolved = JSON.parse(resolvedJson as string) as Array<{ family: string; postscript?: string }>
    expect(resolved.map((entry) => entry.postscript)).toEqual([
      'DIN-Regular',
      'DIN-BoldFace',
      'Songti',
      'Kaiti',
      'Heiti',
    ])

    // UTF-8 byte accounting in decodeHostFontPayload & continue-past-oversized in createDesktopHostFontSource.
    const previous = resourceBudget.resourceLimits()
    const limitsSpy = vi.spyOn(resourceBudget, 'resourceLimits').mockReturnValue({
      ...previous,
      maxHostFontBytes: 1024,
      maxHostFontPayloadBytes: 300,
      maxHostFontWireBytes: 240,
    })
    try {
      // 100 CJK chars => UTF-16 length 100 (<= 240), UTF-8 byte length 300 (> 240).
      expect(decodeHostFontPayload('宋'.repeat(100), 'document')).toBeUndefined()
      expect(decodeHostFontPayload('宋'.repeat(80), 'document')).toBe('宋'.repeat(80))

      // First font ('DIN' -> f-din) exceeds remaining payload budget (360 bytes > 300 payload cap),
      // while smaller later font ('宋体') still fits and must NOT be dropped by a `break`.
      const bigBase64 = 'A'.repeat(480) // estimated 360 bytes (> 300 payload cap)
      const smallBase64 = 'QUJDRA==' // estimated 6 bytes
      const partialDoc = {
        id: 'budget-skip-doc',
        designSystem: {
          fontSources: {
            n1: { style: 'DIN', runs: { '0': '宋体' } },
          },
        },
        nodes: {},
      } as unknown as DesignDocument
      const skippedJson = await createDesktopHostFontSource(
        makeBridge({ 'f-din': bigBase64, 'f-song': smallBase64 }),
      )(JSON.stringify(partialDoc), partialDoc)
      const skipped = JSON.parse(skippedJson as string) as Array<{ family: string }>
      expect(skipped.map((entry) => entry.family)).toEqual(['宋体'])
    } finally {
      limitsSpy.mockRestore()
    }
  })
})
