import { afterEach, describe, expect, test } from 'vitest'
import {
  autoLayoutInsertionParent,
  canvasDropFrame,
  canvasMoveKeepsContainer,
  containingFrame,
  insideParentFrame,
} from './canvas-drop'
import { createSmartGuidesIndex, parseSmartSnap, smartGuidesSnapWorld } from './canvas-smart-guides'
import { Editor } from './engine'
import { allParents } from './geometry'
import { interfacePreference } from './interface-preference'
import { applyNodeSizing, fillFlowAxes, hoistVariantSetLayoutSizing, restoreCanvasDropSizing } from './layout-sizing'
import { blank, defaultLayout, defaultSizing, node, paint, type Bounds } from './model'
import type { PrototypeState } from './prototype'
import { DEVICE_FRAME_PRESETS } from './prototype-device'
import { shortcutPlatform } from './shortcut-profiles'
import {
  collectActiveKeyScope,
  collectTextLinkHotspots,
  isPrototypeShortcutBlockedTarget,
  layoutFigmaOverlayOffset,
  resolvePrototypeStep,
  stickyAnchorOffset,
} from './prototype-player-helpers'
import {
  computeFigmaPreviewMetrics,
  resolveInitialFigmaStartNode,
  scaleDeviceMetrics,
  shouldUseTransparentOverlay,
} from './prototype-preview-layout'

const editors: Editor[] = []

afterEach(() => {
  while (editors.length) editors.pop()?.dispose()
  interfacePreference.reset()
})

describe('#8108 R81-G2: canvas-smart-guides', () => {
  test('parseSmartSnap fails closed on booleans and numeric strings', () => {
    const coerced = parseSmartSnap(JSON.stringify({
      dx: true,
      dy: '5',
      guides: [
        { axis: 'x', position: '90', start: false, end: 60 },
        { axis: 'y', position: 40, start: 0, end: true },
      ],
    }))
    expect(coerced.dx).toBe(0)
    expect(coerced.dy).toBe(0)
    expect(coerced.guides).toEqual([null, null])
    expect(parseSmartSnap('null')).toEqual({ dx: 0, dy: 0, guides: [null, null] })
  })

  test('boundary rejection clears guides, targetSpans, and gaps in both smartGuidesSnapWorld and createSmartGuidesIndex', () => {
    const siblings: Bounds[] = [
      { x: 0, y: 10, width: 20, height: 20 },
      { x: 40, y: 10, width: 20, height: 20 },
    ]
    // Equal-spacing position is x = 80; moving at x = 85 has |dx| === 5 === threshold.
    const worldBoundary = smartGuidesSnapWorld({ x: 65, y: 10, width: 20, height: 20 }, undefined, siblings, 5)
    expect(worldBoundary.dx).toBe(0)
    expect(worldBoundary.guides[0]).toBeNull()
    expect(worldBoundary.targetSpans?.[0] ?? null).toBeNull()
    expect(worldBoundary.gaps?.[0] ?? null).toBeNull()

    const index = createSmartGuidesIndex(undefined, siblings, siblings)
    expect(index).toBeDefined()
    try {
      const idxBoundary = index!.snap({ x: 85, y: 10, width: 20, height: 20 }, 5)
      expect(idxBoundary.dx).toBe(0)
      expect(idxBoundary.guides[0]).toBeNull()
      expect(idxBoundary.targetSpans?.[0] ?? null).toBeNull()
      expect(idxBoundary.gaps?.[0] ?? null).toBeNull()

      // Non-positive and non-finite thresholds fail closed before native snap.
      for (const badThreshold of [0, -2, Number.NaN, Number.POSITIVE_INFINITY]) {
        expect(index!.snap({ x: 82, y: 10, width: 20, height: 20 }, badThreshold)).toEqual({
          dx: 0,
          dy: 0,
          guides: [null, null],
        })
      }
    } finally {
      index?.free()
    }
  })
})

describe('#8108 R81-G2: canvas-drop', () => {
  test('insideParentFrame returns false for empty selection and respects explicit options.uiMode over global Sketch preference', () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const doc = blank('Canvas drop isolation')
    const outer = node('frame', 0, 0, 100, 100)
    const child = node('rectangle', 80, 20, 40, 40) // extends 20px beyond outer right edge (x: 80..120)
    const boolGroup = node('vector', 200, 0, 80, 80)
    boolGroup.booleanOperation = 'union'
    const boolOperand = node('rectangle', 0, 0, 40, 40)
    boolGroup.children = [boolOperand.id]
    outer.children = [child.id]
    doc.nodes = {
      [outer.id]: outer,
      [child.id]: child,
      [boolGroup.id]: boolGroup,
      [boolOperand.id]: boolOperand,
    }
    doc.pages[0].children = [outer.id, boolGroup.id]
    const parents = allParents(doc)

    // Empty selection must return false.
    expect(insideParentFrame(doc, [], { x: 50, y: 50 }, parents)).toBe(false)

    // Point (110, 40) is outside outer (0..100) while child's bbox (80..120) still intersects outer:
    // global Sketch fallback returns outer.id, whereas explicit uiMode: 'figma' returns undefined!
    expect(
      canvasDropFrame(doc, doc.pages[0].id, [child.id], { x: 110, y: 40 }, false, undefined, { uiMode: 'sketch' }),
    ).toBe(outer.id)
    expect(
      canvasDropFrame(doc, doc.pages[0].id, [child.id], { x: 110, y: 40 }, false, undefined, { uiMode: 'figma' }),
    ).toBeUndefined()

    // Explicit uiMode: 'figma' in canvasMoveKeepsContainer also overrides global Sketch preference.
    expect(canvasMoveKeepsContainer(doc, boolOperand.id, true, parents, 'sketch')).toBe(true)
    expect(canvasMoveKeepsContainer(doc, boolOperand.id, true, parents, 'figma')).toBe(false)

    // Forced drag over an overlapping sibling frame inside outer in explicit Figma mode.
    const siblingFrame = node('frame', 20, 20, 60, 60)
    outer.children.push(siblingFrame.id)
    doc.nodes[siblingFrame.id] = siblingFrame
    const updatedParents = allParents(doc)
    const forceEvent = shortcutPlatform() === 'mac' ? { metaKey: true } : { ctrlKey: true }
    expect(
      insideParentFrame(doc, [child.id], { x: 40, y: 40 }, updatedParents, {
        page: doc.pages[0].id,
        uiMode: 'figma',
        event: forceEvent,
      }),
    ).toBe(false)
  })

  test('Sketch fallback loop enforces ancestor clip:true and parent-chain helpers guard cyclic parent maps', () => {
    interfacePreference.set({ uiMode: 'sketch' })
    const doc = blank('Sketch clipped fallback')
    const clipParent = node('frame', 0, 0, 100, 100)
    clipParent.clip = true
    const innerFrame = node('frame', 80, 0, 100, 100)
    const child = node('rectangle', 50, 20, 30, 30) // world x: 130..160 (outside clipParent 0..100)
    innerFrame.children = [child.id]
    clipParent.children = [innerFrame.id]
    doc.nodes = { [clipParent.id]: clipParent, [innerFrame.id]: innerFrame, [child.id]: child }
    doc.pages[0].children = [clipParent.id]

    // Point (140, 35) is inside child & innerFrame, but clipped out by clipParent.
    // Even with pruneClippedRoots: false, Sketch fallback must respect ancestor clip:true!
    expect(
      canvasDropFrame(doc, doc.pages[0].id, [child.id], { x: 140, y: 35 }, false, undefined, { pruneClippedRoots: false }),
    ).toBeUndefined()

    // Cyclic parent map must terminate cleanly without hanging.
    const cyclicParents = new Map<string, string>([
      [child.id, innerFrame.id],
      [innerFrame.id, clipParent.id],
      [clipParent.id, child.id],
    ])
    const cycleGroupA = node('group', 0, 0, 50, 50)
    const cycleGroupB = node('group', 0, 0, 50, 50)
    const cycleDoc = blank('Cycle')
    cycleDoc.nodes = { [cycleGroupA.id]: cycleGroupA, [cycleGroupB.id]: cycleGroupB }
    const loopMap = new Map<string, string>([
      [cycleGroupA.id, cycleGroupB.id],
      [cycleGroupB.id, cycleGroupA.id],
    ])
    expect(containingFrame(cycleDoc, cycleGroupA.id, loopMap)).toBeUndefined()
    expect(containingFrame(doc, child.id, cyclicParents)).toBe(innerFrame.id)

    // autoLayoutInsertionParent on cyclic document children terminates cleanly.
    cycleGroupA.children = [cycleGroupB.id]
    cycleGroupB.children = [cycleGroupA.id]
    cycleDoc.pages[0].children = [cycleGroupA.id]
    expect(autoLayoutInsertionParent(cycleDoc, cycleDoc.pages[0].id, { x: 10, y: 10 }, [cycleGroupA.id])).toBeUndefined()
  })
})

describe('#8108 R81-G2: prototype-preview-layout', () => {
  test('computeFigmaPreviewMetrics and scaleDeviceMetrics guard against NaN and non-finite inputs', () => {
    const metrics = computeFigmaPreviewMetrics({
      frameWidth: Number.NaN,
      frameHeight: Number.POSITIVE_INFINITY,
      stageWidth: Number.NaN,
      stageHeight: 600,
      scaleMode: 'fit',
    })
    expect(Number.isFinite(metrics.zoom)).toBe(true)
    expect(Number.isFinite(metrics.width)).toBe(true)
    expect(Number.isFinite(metrics.height)).toBe(true)
    expect(Number.isFinite(metrics.percent)).toBe(true)
    expect(metrics.width).toBeGreaterThanOrEqual(1)
    expect(metrics.height).toBeGreaterThanOrEqual(1)

    const preset = DEVICE_FRAME_PRESETS.find(item => item.bezelPx > 0) ?? DEVICE_FRAME_PRESETS[0]
    const scaled = scaleDeviceMetrics(preset, Number.NaN)
    for (const value of Object.values(scaled)) {
      expect(Number.isFinite(value)).toBe(true)
    }
  })

  test('shouldUseTransparentOverlay recognizes opaque 8-digit hex and rejects invalid 7-char color strings', () => {
    const doc = blank('Overlay colors')
    const makeFrame = (color: string) => {
      const frame = node('frame', 0, 0, 200, 200)
      frame.fills = [paint(color)]
      return frame
    }
    expect(shouldUseTransparentOverlay(doc, makeFrame('#ff0000'), false)).toBe(false)
    expect(shouldUseTransparentOverlay(doc, makeFrame('#ff0000ff'), false)).toBe(false)
    expect(shouldUseTransparentOverlay(doc, makeFrame('color(srgb 1 0 0 / 1)'), false)).toBe(false)
    expect(shouldUseTransparentOverlay(doc, makeFrame('invalid'), false)).toBe(true)
    expect(shouldUseTransparentOverlay(doc, makeFrame('#12345g'), false)).toBe(true)
    expect(shouldUseTransparentOverlay(doc, makeFrame('#ff000080'), false)).toBe(true)
    expect(shouldUseTransparentOverlay(doc, makeFrame('color(srgb 1 0 0 / 0.5)'), false)).toBe(true)
  })

  test('resolveInitialFigmaStartNode rejects cross-page explicitStart and guards cyclic parent chains', () => {
    const doc = blank('Cross-page start')
    const page1Frame = node('frame', 0, 0, 320, 480)
    const page2Frame = node('frame', 0, 0, 320, 480)
    doc.pages[0].children = [page1Frame.id]
    doc.pages.push({ id: 'page-2', name: 'Page 2', children: [page2Frame.id], background: '#ffffff' })
    doc.nodes = { [page1Frame.id]: page1Frame, [page2Frame.id]: page2Frame }

    expect(resolveInitialFigmaStartNode(doc, doc.pages[0].id, [], page2Frame.id, false)).toBe(page1Frame.id)
    expect(resolveInitialFigmaStartNode(doc, 'page-2', [], page2Frame.id, false)).toBe(page2Frame.id)

    // Cyclic nodes must not infinite-loop ownerPage / isPlayableStart.
    const c1 = node('frame', 0, 0, 100, 100)
    const c2 = node('frame', 0, 0, 100, 100)
    c1.children = [c2.id]
    c2.children = [c1.id]
    const cyclicDoc = blank('Cyclic start')
    cyclicDoc.nodes = { [c1.id]: c1, [c2.id]: c2 }
    cyclicDoc.pages[0].children = [c1.id]
    expect(() => resolveInitialFigmaStartNode(cyclicDoc, cyclicDoc.pages[0].id, [c1.id], c2.id, true)).not.toThrow()
  })
})

describe('#8108 R81-G2: prototype-player-helpers', () => {
  test('stickyAnchorOffset and layoutFigmaOverlayOffset guard zoom <= 0 / NaN against division by zero', () => {
    const stickySplit = {
      layers: [{
        nodeId: 'sticky-1',
        naturalX: 10,
        naturalY: 20,
        maxX: 200,
        maxY: 400,
        descendantIds: new Set(['sticky-1']),
      }],
    } as unknown as Parameters<typeof stickyAnchorOffset>[0]

    for (const badZoom of [0, -1, Number.NaN]) {
      const sticky = stickyAnchorOffset(stickySplit, 'sticky-1', { left: 50, top: 80 }, badZoom, { x: true, y: true })
      expect(sticky).toEqual({ x: 0, y: 0 })

      const overlay = layoutFigmaOverlayOffset(
        { origin: 'bottom-right', padding: 12, triggerAnchor: { x: 40, y: 50, width: 20, height: 20 } },
        { x: 0, y: 0, width: 100, height: 80 },
        { width: 400, height: 600 },
        { left: 20, top: 30 },
        badZoom,
        new Set(),
        () => undefined,
      )
      expect(Number.isFinite(overlay.x)).toBe(true)
      expect(Number.isFinite(overlay.y)).toBe(true)
    }
  })

  test('collectTextLinkHotspots filters out NaN textRun bounds', () => {
    const doc = blank('NaN text link')
    const text = node('text', 10, 20, 200, 40)
    text.text = 'Click here'
    text.textRuns = [
      { start: Number.NaN, end: Number.NaN, link: 'https://example.com' },
      { start: 0, end: Number.NaN, link: 'https://example.com' },
    ]
    doc.nodes[text.id] = text
    doc.pages[0].children = [text.id]

    const hotspots = collectTextLinkHotspots(
      doc,
      [{ id: text.id, bounds: { x: 10, y: 20, width: 200, height: 40 } }],
      new Set([text.id]),
      new Set(),
      new Set(),
      () => false,
      raw => raw,
    )
    expect(hotspots).toEqual([])
  })

  test('collectActiveKeyScope breaks cycles, resolvePrototypeStep skips hidden frames, and ARIA text roles block shortcuts', () => {
    const doc = blank('Player guards')
    const f1 = node('frame', 0, 0, 200, 200)
    const fHidden = node('frame', 240, 0, 200, 200)
    fHidden.visible = false
    const f3 = node('frame', 480, 0, 200, 200)
    const cyclicA = node('group', 0, 0, 40, 40)
    const cyclicB = node('group', 0, 0, 40, 40)
    cyclicA.children = [cyclicB.id]
    cyclicB.children = [cyclicA.id]
    doc.nodes = {
      [f1.id]: f1,
      [fHidden.id]: fHidden,
      [f3.id]: f3,
      [cyclicA.id]: cyclicA,
      [cyclicB.id]: cyclicB,
    }
    doc.pages[0].children = [f1.id, fHidden.id, f3.id, cyclicA.id]

    // Cyclic overlay subtree does not overflow the stack.
    const scope = collectActiveKeyScope(doc, [{ id: cyclicA.id }], new Set([f1.id]))
    expect(scope.has(cyclicA.id)).toBe(true)
    expect(scope.has(cyclicB.id)).toBe(true)

    // Back-stepping skips hidden frame in history and lands on visible f1.
    const state: PrototypeState = {
      current: f3.id,
      history: [f1.id, fHidden.id],
      overlays: [],
      values: {},
      transitionMs: 0,
    }
    const back = resolvePrototypeStep(doc, state, [{ id: f1.id }, { id: fHidden.id }, { id: f3.id }], 2, -1, false)
    expect(back?.targetId).toBe(f1.id)

    // Stepping when only hidden frame remains returns undefined.
    const onlyHidden = resolvePrototypeStep(
      doc,
      { ...state, history: [fHidden.id] },
      [{ id: fHidden.id }, { id: f3.id }],
      1,
      -1,
      false,
    )
    expect(onlyHidden).toBeUndefined()

    // ARIA textbox and spinbutton block prototype shortcuts.
    const fakeRole = (role: string) => ({
      closest: (selector: string) => (selector.includes(`[role="${role}"]`) ? {} : null),
    }) as unknown as EventTarget
    expect(isPrototypeShortcutBlockedTarget(fakeRole('textbox'))).toBe(true)
    expect(isPrototypeShortcutBlockedTarget(fakeRole('spinbutton'))).toBe(true)
    expect(isPrototypeShortcutBlockedTarget(fakeRole('button'))).toBe(false)
  })
})

describe('#8108 R81-G2: layout-sizing', () => {
  test('applyNodeSizing({ absolute: true }) fixes flow/relative axes and clears grid placement', () => {
    const doc = blank('Absolute sizing')
    const grid = node('frame', 0, 0, 300, 200)
    grid.layout = { ...defaultLayout(), mode: 'grid', columns: 3 }
    const child = node('rectangle', 0, 0, 80, 60)
    child.sizing = {
      ...defaultSizing(),
      width: 'fill',
      height: 'relative',
      heightRatio: 0.5,
      columnStart: 2,
      rowStart: 1,
      columnSpan: 2,
      rowSpan: 2,
      justifySelf: 'end',
    }
    grid.children = [child.id]
    doc.nodes = { [grid.id]: grid, [child.id]: child }
    doc.pages[0].children = [grid.id]

    applyNodeSizing(doc, child, { absolute: true }, { figma: true, parentId: grid.id })
    expect(child.sizing).toMatchObject({
      absolute: true,
      width: 'fixed',
      height: 'fixed',
      columnSpan: 1,
      rowSpan: 1,
    })
    expect(child.sizing?.heightRatio).toBeUndefined()
    expect(child.sizing?.columnStart).toBeUndefined()
    expect(child.sizing?.rowStart).toBeUndefined()
    expect(child.sizing?.justifySelf).toBeUndefined()
  })

  test('restoreCanvasDropSizing cleans non-layout sizing on free destinations without restore entries, hoistVariantSetLayoutSizing rejects NaN spans, and fillFlowAxes localizes undo labels', () => {
    const doc = blank('Free drop & hoist')
    const freeChild = node('rectangle', 10, 10, 80, 40)
    freeChild.sizing = {
      ...defaultSizing(),
      width: 'fill',
      height: 'relative',
      widthRatio: 0.4,
      heightRatio: 0.25,
      absolute: true,
      columnStart: 2,
      columnSpan: 3,
    }
    doc.nodes[freeChild.id] = freeChild
    doc.pages[0].children = [freeChild.id]

    restoreCanvasDropSizing(doc, new Map(), [freeChild.id], false)
    expect(freeChild.sizing).toMatchObject({
      width: 'fixed',
      height: 'fixed',
      absolute: false,
      columnSpan: 1,
      rowSpan: 1,
    })
    expect(freeChild.sizing?.widthRatio).toBeUndefined()
    expect(freeChild.sizing?.heightRatio).toBeUndefined()
    expect(freeChild.sizing?.columnStart).toBeUndefined()

    // NaN spans never propagate in hoistVariantSetLayoutSizing.
    const gridParent = node('frame', 0, 0, 400, 300)
    gridParent.layout = { ...defaultLayout(), mode: 'grid', columns: 3 }
    const setNode = node('section', 0, 0, 200, 120)
    const variant = node('frame', 0, 0, 100, 60)
    variant.sizing = {
      ...defaultSizing(),
      width: 'fill',
      columnSpan: Number.NaN,
      rowSpan: Number.NaN,
    }
    hoistVariantSetLayoutSizing(gridParent, setNode, [variant])
    expect(setNode.sizing?.columnSpan).toBe(1)
    expect(setNode.sizing?.rowSpan).toBe(1)

    // fillFlowAxes uses English undoLabel when locale is 'en'.
    interfacePreference.set({ locale: 'en', uiMode: 'figma' })
    const flowDoc = blank('Fill axes label')
    const flow = node('frame', 0, 0, 300, 120)
    flow.layout = { ...defaultLayout(), mode: 'horizontal' }
    const item = node('rectangle', 0, 0, 80, 40)
    flow.children = [item.id]
    flowDoc.nodes = { [flow.id]: flow, [item.id]: item }
    flowDoc.pages[0].children = [flow.id]
    const editor = new Editor(flowDoc)
    editors.push(editor)
    fillFlowAxes(editor, item.id, flow.id, ['width'], true)
    expect(editor.undoLabel).toBe('Change Responsive Sizing')
  })
})
