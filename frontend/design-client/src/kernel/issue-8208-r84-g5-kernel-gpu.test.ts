import { describe, expect, test } from 'vitest'
import type { ImageAdjust } from '../model'
import { copyWitness } from './compilation-witness'
import { FrameResources } from './gpu/frame-resources'
import { frameValue } from './gpu/frame-wire.test-helper'
import {
  adjustLinearPremultiplied,
  adjustRgba8Premultiplied,
  applyImageAdjust,
  imageAdjustActive,
  imageAdjustTag,
} from './gpu/image-adjust'
import {
  createCurveArenaSlot,
  decodeScenePacket,
  restoreLaneRanges,
  scenePacketWitness,
} from './gpu/scene-packet'
import { coveredSourceDetail, sourceTileBringsDetail } from './source-viewport-plan'
import {
  budgetTileLimit,
  exactBucketScale,
  lodBucketScale,
  planTiles,
  tilesCoverBounds,
  type RasterTile,
} from './tile-cache'
import {
  prioritizeTileFill,
  tileFrameTimeBudgetMs,
  tileOverlapsViewport,
  tileViewportDistance,
} from './tile-scheduler'

function buildCurveResourcePacket({
  version = 1,
  scope = 'arena-scope',
  frameSequence = 1,
  curveId = 1,
  curves = [10, 20, 30, 40],
  vertices = [] as number[],
  laneRanges = [] as Array<[number, number]>,
  omitCurveBody = false,
}: {
  version?: 1 | 2 | 3
  scope?: string
  frameSequence?: number
  curveId?: number
  curves?: number[]
  vertices?: number[]
  laneRanges?: Array<[number, number]>
  omitCurveBody?: boolean
}): Uint8Array {
  const plan = {
    version: 1,
    nodes: ['n1'],
    roots: ['n1'],
    parents: [],
    rootFor: [['n1', 'n1']],
    unknownEffectSubtrees: [],
    imageUses: [],
    features: 0,
    opaqueSolidRuns: [],
  }
  const meta = frameValue({
    version: 8,
    roots: ['n1'],
    width: 64,
    height: 64,
    resourceScope: scope,
    frameSequence,
    nodeResources: [['n1', 10]],
    scenePlan: 20,
    curveResources: { words: curves.length, ids: [curveId] },
  })
  const nodeBytes = frameValue({
    node: { id: 'n1', fills: [], strokes: [], children: [] },
    sourceIdentity: 1,
  })
  const planBytes = frameValue(plan)
  const curveF32 = new Float32Array(curves)
  const curveBytes = new Uint8Array(curveF32.buffer, curveF32.byteOffset, curveF32.byteLength)
  const resources: Array<{ id: number; kind: number; bytes: Uint8Array }> = [
    { id: 10, kind: 2, bytes: nodeBytes },
    { id: 20, kind: 3, bytes: planBytes },
  ]
  if (!omitCurveBody) resources.push({ id: curveId, kind: 4, bytes: curveBytes })

  const start = Math.ceil((24 + meta.length) / 4) * 4
  const nvBytes = vertices.length * 4
  const laneDirBytes = version === 3 ? 4 + laneRanges.length * 8 : 0
  const payloadBytes = resources.reduce((sum, r) => sum + 9 + r.bytes.length, 0)
  const total = start + nvBytes + laneDirBytes + payloadBytes
  const packet = new Uint8Array(total)
  const view = new DataView(packet.buffer)
  view.setUint32(0, 0x43534746, true)
  view.setUint32(4, version, true)
  view.setUint32(8, meta.length, true)
  view.setUint32(12, vertices.length, true)
  view.setUint32(16, 0, true)
  view.setUint32(20, payloadBytes, true)
  packet.set(meta, 24)
  if (vertices.length) {
    const vF32 = new Float32Array(vertices)
    packet.set(new Uint8Array(vF32.buffer), start)
  }
  if (version === 3) {
    const laneOffset = start + nvBytes
    view.setUint32(laneOffset, laneRanges.length, true)
    for (let i = 0; i < laneRanges.length; i++) {
      view.setUint32(laneOffset + 4 + i * 8, laneRanges[i][0], true)
      view.setUint32(laneOffset + 4 + i * 8 + 4, laneRanges[i][1], true)
    }
  }
  let cursor = start + nvBytes + laneDirBytes
  for (const r of resources) {
    view.setUint32(cursor, r.id, true)
    packet[cursor + 4] = r.kind
    view.setUint32(cursor + 5, r.bytes.length, true)
    packet.set(r.bytes, cursor + 9)
    cursor += 9 + r.bytes.length
  }
  return packet
}

const makeAdjust = (partial: Partial<ImageAdjust>): ImageAdjust => ({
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

describe('#8208 R84-G5 Frontend Kernel & GPU Pipeline regressions', () => {
  test('scene-packet: CurveArenaSlot never aliases or poisons prior scenes, WeakMap cache, or witnesses', () => {
    const arena = createCurveArenaSlot()
    const packetA = buildCurveResourcePacket({ scope: 'shared-scope', frameSequence: 1, curveId: 1, curves: [10, 20, 30, 40] })
    const packetB = buildCurveResourcePacket({ scope: 'shared-scope', frameSequence: 2, curveId: 3, curves: [999, 888, 777, 666] })

    const sceneA = decodeScenePacket(packetA, undefined, undefined, arena)
    const witnessBefore = copyWitness(scenePacketWitness(packetA))
    expect(Array.from(sceneA.curves ?? [])).toEqual([10, 20, 30, 40])

    const sceneB = decodeScenePacket(packetB, undefined, undefined, arena)
    expect(Array.from(sceneB.curves ?? [])).toEqual([999, 888, 777, 666])

    // Prior returned scene, WeakMap-cached decode, and witness for packetA stay immutable.
    expect(Array.from(sceneA.curves ?? [])).toEqual([10, 20, 30, 40])
    expect(Array.from(decodeScenePacket(packetA).curves ?? [])).toEqual([10, 20, 30, 40])
    expect(copyWitness(scenePacketWitness(packetA))).toEqual(witnessBefore)
  })

  test('scene-packet: CurveArenaSlot without a lease never reuses stale curves for same scope + curveId + length', () => {
    const arena = createCurveArenaSlot()
    const packetA = buildCurveResourcePacket({ scope: 'no-lease-scope', frameSequence: 1, curveId: 7, curves: [10, 20, 30, 40] })
    const packetB = buildCurveResourcePacket({ scope: 'no-lease-scope', frameSequence: 2, curveId: 7, curves: [999, 888, 777, 666] })

    const sceneA = decodeScenePacket(packetA, undefined, undefined, arena)
    expect(Array.from(sceneA.curves ?? [])).toEqual([10, 20, 30, 40])

    const sceneB = decodeScenePacket(packetB, undefined, undefined, arena)
    expect(Array.from(sceneB.curves ?? [])).toEqual([999, 888, 777, 666])
    expect(Array.from(sceneA.curves ?? [])).toEqual([10, 20, 30, 40])

    // Positive control: identical leased packet reuses arena buffer without mutation.
    const store = new FrameResources()
    const leasedArena = createCurveArenaSlot()
    const l1 = store.capture()
    const leasedA = buildCurveResourcePacket({ scope: 'leased-scope', frameSequence: 1, curveId: 11, curves: [1, 2, 3, 4] })
    const decoded1 = decodeScenePacket(leasedA, store, l1, leasedArena)
    l1.release()
    const buf1 = leasedArena.buffer
    const l2 = store.capture()
    const leasedB = buildCurveResourcePacket({ scope: 'leased-scope', frameSequence: 2, curveId: 11, curves: [1, 2, 3, 4], omitCurveBody: true })
    const decoded2 = decodeScenePacket(leasedB, store, l2, leasedArena)
    l2.release()
    expect(leasedArena.buffer).toBe(buf1)
    expect(Array.from(decoded1.curves ?? [])).toEqual([1, 2, 3, 4])
    expect(Array.from(decoded2.curves ?? [])).toEqual([1, 2, 3, 4])
  })

  test('scene-packet: version 3 with curveResources and laneDirectory > totalBytes decodes without RangeError', () => {
    const laneRanges: Array<[number, number]> = Array.from({ length: 10 }, (_, i) => [i * 2, 2])
    const packetNoArena = buildCurveResourcePacket({
      version: 3,
      scope: 'v3-scope',
      frameSequence: 1,
      curveId: 5,
      curves: [1, 2],
      vertices: [3, 4],
      laneRanges,
    })
    const packetWithArena = buildCurveResourcePacket({
      version: 3,
      scope: 'v3-scope',
      frameSequence: 2,
      curveId: 6,
      curves: [5, 6],
      vertices: [7, 8],
      laneRanges,
    })

    const fresh = decodeScenePacket(packetNoArena)
    expect(Array.from(fresh.vertices)).toEqual([3, 4])
    expect(Array.from(fresh.curves ?? [])).toEqual([1, 2])

    const arena = createCurveArenaSlot()
    const pooled = decodeScenePacket(packetWithArena, undefined, undefined, arena)
    expect(Array.from(pooled.vertices)).toEqual([7, 8])
    expect(Array.from(pooled.curves ?? [])).toEqual([5, 6])
  })

  test('scene-packet: restoreLaneRanges rejects odd-length arrays and copies empty-range slices', () => {
    expect(() => restoreLaneRanges(new Uint8Array([1, 2, 3]), [])).toThrow('Invalid packed curve lane')
    expect(() => restoreLaneRanges(new Uint8Array([1, 2, 3, 4, 5]), [[0, 2]])).toThrow('Invalid packed curve lane')
    const input = new Uint8Array([10, 20, 30, 40])
    const restored = restoreLaneRanges(input, [])
    expect(Array.from(restored)).toEqual([10, 20, 30, 40])
    expect(restored).not.toBe(input)
    input[0] = 99
    expect(restored[0]).toBe(10)
  })

  test('image-adjust: rejects NaN sliders, drops dead fields from active gate, bounds exposure, and guards Infinity alpha', () => {
    // NaN sliders must not activate or black out pixels.
    const nanContrast = makeAdjust({ contrast: Number.NaN })
    expect(imageAdjustActive(nanContrast)).toBe(false)
    const pixel = new Uint8Array([120, 180, 220, 255])
    expect(Array.from(adjustRgba8Premultiplied(pixel, nanContrast))).toEqual([120, 180, 220, 255])

    // Mixed finite + NaN sliders keep finite output without NaN blackout.
    const mixedNan = makeAdjust({ exposure: 0.25, contrast: Number.NaN, tint: Number.POSITIVE_INFINITY })
    expect(imageAdjustActive(mixedNan)).toBe(true)
    const mixedBytes = adjustRgba8Premultiplied(pixel, mixedNan)
    expect(mixedBytes[0]).toBeGreaterThan(0)
    expect(mixedBytes[1]).toBeGreaterThan(0)
    expect(mixedBytes[2]).toBeGreaterThan(0)

    // Dead carried-only fields never activate a no-op pass (cache tags remain distinct).
    for (const dead of [{ detail: 0.5 }, { vignette: 0.4 }, { brightness: 0.3 }]) {
      expect(imageAdjustActive(makeAdjust(dead))).toBe(false)
      expect(imageAdjustTag(makeAdjust(dead))).not.toBe(imageAdjustTag(makeAdjust({})))
    }

    // Large finite exposure=160 stays finite in SDR & linear paths.
    const extremeExposure = makeAdjust({ exposure: 160 })
    const sdr = applyImageAdjust([0.5, 0.4, 0.3], extremeExposure, false)
    expect(sdr.every(Number.isFinite)).toBe(true)
    const hdr = adjustLinearPremultiplied(new Float32Array([2, 2, 2, 1]), extremeExposure, true)
    expect(Array.from(hdr).every(Number.isFinite)).toBe(true)

    // Non-finite alpha=Infinity never poisons linear output (active and inactive).
    for (const adj of [makeAdjust({}), makeAdjust({ exposure: 0.4 })]) {
      const out = adjustLinearPremultiplied(new Float32Array([0.5, 0.5, 0.5, Number.POSITIVE_INFINITY]), adj, true)
      expect(Array.from(out)).toEqual([0, 0, 0, 0])
    }
  })

  test('tile-scheduler: rejects negative viewport/gutter, NaN phase, and out-of-range tileFrameBudgetMs', () => {
    const validTile: RasterTile = { key: 'ok', x: 0, y: 0, width: 514, height: 514, zoom: 1, gutter: 1 }
    expect(tileOverlapsViewport(validTile, { x: 0, y: 0, width: -50, height: 100 })).toBe(false)
    expect(tileOverlapsViewport(validTile, { x: 0, y: 0, width: 100, height: 0 })).toBe(false)

    const negGutterOffscreen: RasterTile = { key: 'neg-g', x: 530, y: 0, width: 514, height: 514, zoom: 1, gutter: -50 }
    const vp = { x: 0, y: 0, width: 500, height: 500 }
    expect(tileOverlapsViewport(negGutterOffscreen, vp)).toBe(false)
    expect(tileViewportDistance(negGutterOffscreen, vp)).toBe(Number.MAX_SAFE_INTEGER)
    expect(prioritizeTileFill([negGutterOffscreen], vp)).toEqual({ onScreen: [], offScreen: [] })

    const nanPhase: RasterTile = { key: 'nan-p', x: 0, y: 0, width: 514, height: 514, zoom: 1, gutter: 1, phaseX: Number.NaN }
    expect(tileOverlapsViewport(nanPhase, vp)).toBe(false)
    expect(tileViewportDistance(nanPhase, vp)).toBe(Number.MAX_SAFE_INTEGER)
    expect(prioritizeTileFill([nanPhase], vp)).toEqual({ onScreen: [], offScreen: [] })

    // Budget validation parity with createTileSchedulePolicy.
    for (const badBudget of [999, 0.5, -5, 0, Number.NaN]) {
      expect(() => tileFrameTimeBudgetMs({ tileFrameBudgetMs: badBudget })).toThrow(/tile frame budget/)
    }
    expect(tileFrameTimeBudgetMs({ tileFrameBudgetMs: 12 })).toBe(12)
  })

  test('tile-cache: guards zero-zoom tilesCoverBounds, zero-byte budgetTileLimit, NaN buckets, and zero-width planTiles', () => {
    const zeroZoomTile: RasterTile = { key: 'z0', x: -1, y: -1, width: 514, height: 514, zoom: 0, gutter: 1 }
    expect(tilesCoverBounds([zeroZoomTile], { x: 0, y: 0, width: 100, height: 100 })).toBe(false)
    expect(tilesCoverBounds([{ ...zeroZoomTile, zoom: -1 }], { x: 0, y: 0, width: 100, height: 100 })).toBe(false)
    expect(tilesCoverBounds([{ ...zeroZoomTile, zoom: Number.NaN }], { x: 0, y: 0, width: 100, height: 100 })).toBe(false)

    expect(budgetTileLimit(0, true)).toBe(0)
    expect(budgetTileLimit(0, false)).toBe(0)
    expect(budgetTileLimit(128 * 1024 * 1024, false)).toBe(64)
    expect(budgetTileLimit(128 * 1024 * 1024, true)).toBe(18)

    for (const bad of [Number.NaN, 0, -1, Number.POSITIVE_INFINITY]) {
      expect(() => lodBucketScale(bad)).toThrow(RangeError)
      expect(() => exactBucketScale(bad)).toThrow(RangeError)
    }

    expect(planTiles({ x: 0, y: 0, width: 0, height: 100 }, 1)).toEqual([])
    expect(planTiles({ x: 10, y: 10, width: 0, height: 100 }, 1)).toEqual([])
    expect(planTiles({ x: 10, y: 10, width: 100, height: 0 }, 1)).toEqual([])
  })

  test('source-viewport-plan: rejects zero-zoom tiles and returns one single-phase complete finest tier', () => {
    const view = { x: 0, y: 0, zoom: 1 }
    const target = { view, width: 100, height: 100 }
    const zeroZoom: RasterTile = { key: 'z0', x: -1, y: -1, width: 102, height: 102, zoom: 0, gutter: 1 }
    expect(sourceTileBringsDetail(zeroZoom, view, target, [])).toBe(false)
    expect(sourceTileBringsDetail({ ...zeroZoom, zoom: Number.NaN }, view, target, [])).toBe(false)

    const coarse = { key: 'c', x: 0, y: 0, width: 100, height: 100, zoom: 1, gutter: 0, phaseX: 0, phaseY: 0, used: 1 }
    const finePhase0 = { key: 'f0', x: 0, y: 0, width: 200, height: 200, zoom: 2, gutter: 0, phaseX: 0, phaseY: 0, used: 2 }
    const finePhaseHalf = { key: 'f5', x: 0, y: 0, width: 202, height: 202, zoom: 2, gutter: 0, phaseX: 0.5, phaseY: 0, used: 3 }
    const chosen = coveredSourceDetail([coarse, finePhase0, finePhaseHalf], target, [coarse], false)
    expect(chosen).toEqual([finePhaseHalf])
  })
})
