import { describe, expect, it, vi } from 'vitest'
import { freezeOwnedDocument } from '../immutable-document'
import { blank, node, type DesignDocument } from '../model'
import { BitmapRetirement } from './bitmap-retirement'
import { Graph } from './graph'
import { createGraphHistoryState } from './graph-history-state'
import { augmentedDocumentJson } from './op-sync'
import {
  planTileAdmission,
  retireRejectedTile,
  TileAdmissionBudgetError,
  TileAdmissionTracker,
  type AdmissionTile,
} from './tile-admission'
import { budgetTileLimit, devicePixelPhase, planTiles, tileLevel, type RasterTile } from './tile-cache'
import { focusTilesDuringZoom, retainedPreviewUnderlay } from './zoom-underlay'

function makeAdmissionTile(key: string, width: number, height: number, gpuTile?: number): AdmissionTile {
  return {
    key,
    width,
    height,
    bytes: new Uint8Array(0),
    ...(gpuTile !== undefined ? { gpuTile } : {}),
  }
}

describe('Issue #8076: render tile kernel & graph history fixes', () => {
  it('carries IEEE-754 tiny negative devicePixelPhase into 0 and rejects non-finite/negative tileLevel and budgetTileLimit', () => {
    const phase = devicePixelPhase(-1e-17, 1)
    expect(phase).toBe(0)
    expect(() =>
      planTiles({ x: 0, y: 0, width: 512, height: 512 }, 1, 16, { x: phase, y: devicePixelPhase(-1e-17, 2) }),
    ).not.toThrow()

    expect(() => tileLevel(-1)).toThrow(RangeError)
    expect(() => tileLevel(0)).toThrow(RangeError)
    expect(() => tileLevel(Number.NaN)).toThrow(RangeError)
    expect(() => tileLevel(Number.POSITIVE_INFINITY)).toThrow(RangeError)

    expect(() => budgetTileLimit(Number.NaN, false)).toThrow(RangeError)
    expect(() => budgetTileLimit(-1, false)).toThrow(RangeError)
    expect(() => budgetTileLimit(Number.POSITIVE_INFINITY, true)).toThrow(RangeError)
    expect(budgetTileLimit(0, false)).toBe(16)
  })

  it('releases gpuTile handle 0 on rejection and blocks NaN/negative tile dimensions from bypassing budget', () => {
    const released: number[][] = []
    const retirement = new BitmapRetirement()
    const tile0 = makeAdmissionTile('k0', 512, 512, 0)
    retireRejectedTile(tile0, [], retirement, ids => released.push(ids))
    expect(released).toEqual([[0]])

    // Shared gpuTile 0 with a live survivor must NOT be released.
    const releasedShared: number[][] = []
    retireRejectedTile(tile0, [makeAdmissionTile('other', 512, 512, 0)], retirement, ids => releasedShared.push(ids))
    expect(releasedShared).toEqual([])

    const emptyLive = new Map<string, AdmissionTile>()
    const tracker = new TileAdmissionTracker<AdmissionTile>()
    for (const bad of [
      makeAdmissionTile('nan-w', Number.NaN, 512),
      makeAdmissionTile('inf-h', 512, Number.POSITIVE_INFINITY),
      makeAdmissionTile('neg-w', -512, 512),
    ]) {
      expect(() =>
        planTileAdmission(emptyLive, bad, { budget: 0, used: new Set(), held: [], pinned: () => false }),
      ).toThrow(TileAdmissionBudgetError)
      expect(() =>
        planTileAdmission(emptyLive, bad, { budget: 10_000_000, used: new Set(), held: [], pinned: () => false, tracker }),
      ).toThrow(TileAdmissionBudgetError)
      expect(Number.isFinite(tracker.bytes)).toBe(true)
      expect(tracker.bytes).toBeGreaterThanOrEqual(0)
    }
  })

  it('rejects zero-height retainedPreviewUnderlay and skips degenerate leading zoom=0 tiles in focusTilesDuringZoom', () => {
    expect(
      retainedPreviewUnderlay(
        { view: { x: 0, y: 0, zoom: 1 }, width: 400, height: 0, dpr: 1, textureWidth: 400, textureHeight: 300 },
        { view: { x: 0, y: 0, zoom: 2 }, width: 400, height: 0, dpr: 1 },
      ),
    ).toBeUndefined()

    const badFirst: RasterTile = { key: 'bad', x: 0, y: 0, width: 514, height: 514, zoom: 0, gutter: 1 }
    const validSecond: RasterTile = { key: 'good', x: -1, y: -1, width: 514, height: 514, zoom: 2, gutter: 1 }
    const focused = focusTilesDuringZoom(
      [badFirst, validSecond],
      { x: 0, y: 0, zoom: 2 },
      { x: 0, y: 0, zoom: 1 },
      { width: 400, height: 300 },
      { side: 256, maxTiles: 2 },
    )
    expect(focused.length).toBeGreaterThan(0)
    expect(focused.every(tile => tile.zoom === 2)).toBe(true)

    // Non-positive or non-finite previous/next zoom returns [] fail-closed.
    expect(
      focusTilesDuringZoom(
        [validSecond],
        { x: 0, y: 0, zoom: 2 },
        { x: 0, y: 0, zoom: -1 },
        { width: 400, height: 300 },
      ),
    ).toEqual([])
    expect(
      focusTilesDuringZoom(
        [validSecond],
        { x: 0, y: 0, zoom: Number.NaN },
        { x: 0, y: 0, zoom: 1 },
        { width: 400, height: 300 },
      ),
    ).toEqual([])
  })

  it('keeps real Rust Graph and TS redo stacks synchronized when syncFrames.onFrame throws on apply', () => {
    const base = blank('Sync Frame Redo Integrity')
    const rect = node('rectangle', 0, 0, 100, 50)
    base.nodes[rect.id] = rect
    base.pages[0].children = [rect.id]
    expect(freezeOwnedDocument(base)).toBe(true)

    const withWidth = (width: number): DesignDocument => {
      const next: DesignDocument = {
        ...base,
        nodes: { ...base.nodes, [rect.id]: { ...rect, width } },
      }
      expect(freezeOwnedDocument(next)).toBe(true)
      return next
    }
    const docA = withWidth(140)
    const docB = withWidth(180)
    const docC = withWidth(260)

    // Case 1: Empty redo stack before failed apply.
    const graph1 = Graph.open(augmentedDocumentJson(base))
    const history1 = createGraphHistoryState(base, graph1)
    try {
      history1.apply(0, docA)
      expect(graph1.undoDepth()).toBe(1)
      expect(graph1.redoDepth()).toBe(0)

      history1.setSyncFrameConsumer({
        onFrame: vi.fn(() => {
          throw new Error('transport disconnected')
        }),
      })
      expect(() => history1.apply(1, docB)).toThrow('transport disconnected')

      expect(graph1.undoDepth()).toBe(1)
      expect(graph1.redoDepth()).toBe(0)
      expect(history1.document.nodes[rect.id].width).toBe(140)
      expect((JSON.parse(graph1.documentJson()) as DesignDocument).nodes[rect.id].width).toBe(140)

      // Calling redo must NOT throw mismatch error.
      const redoNoop = history1.redo()
      expect(redoNoop.document.nodes[rect.id].width).toBe(140)
      expect(history1.undo().document.nodes[rect.id].width).toBe(100)
      expect(history1.redo().document.nodes[rect.id].width).toBe(140)
    } finally {
      history1.free()
    }

    // Case 2: Non-empty redo stack (B on redo) before failed apply of C must never cause split-brain.
    const graph2 = Graph.open(augmentedDocumentJson(base))
    const history2 = createGraphHistoryState(base, graph2)
    try {
      history2.apply(0, docA)
      history2.apply(1, docB)
      history2.undo()
      expect(graph2.undoDepth()).toBe(1)
      expect(graph2.redoDepth()).toBe(1)

      history2.setSyncFrameConsumer({
        onFrame() {
          throw new Error('sync boom')
        },
      })
      expect(() => history2.apply(3, docC)).toThrow('sync boom')

      expect(graph2.undoDepth()).toBe(1)
      expect(graph2.redoDepth()).toBe(0)
      expect(history2.document.nodes[rect.id].width).toBe(140)
      expect((JSON.parse(graph2.documentJson()) as DesignDocument).nodes[rect.id].width).toBe(140)

      // Redo is cleanly empty on both sides — never restores failed C on kernel vs old B on TS.
      const afterRedo = history2.redo()
      expect(afterRedo.document.nodes[rect.id].width).toBe(140)
      expect((JSON.parse(graph2.documentJson()) as DesignDocument).nodes[rect.id].width).toBe(140)
    } finally {
      history2.free()
    }
  })
})
