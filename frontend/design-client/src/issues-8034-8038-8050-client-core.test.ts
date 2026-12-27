import type React from 'react'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { createClip, easeInOut } from './animation'
import {
  parentRebaseMatrix,
  rebaseAnimationTracksForReparent,
  rebaseNodeAnimations,
  rebaseNodeLocalGeometryAnimations,
} from './animation-rebase'
import {
  handleCanvasHandleDoubleClick,
  recordCanvasHandleTap,
  toggleFigmaAnchorSmoothing,
  toggleSketchCornerMaxRadius,
} from './canvas-handle-double-click'
import {
  captureNodeGraph,
  parsePortablePacket,
  planNodePaste,
  planPropertyPaste,
  selectedDocument,
  serializePropertyPacket,
} from './clipboard-core'
import { insertInstance, stampKeys } from './components'
import { emptySystem, type LibraryPackage } from './design-system'
import { Editor } from './engine'
import { allParents } from './geometry'
import { interfacePreference } from './interface-preference'
import { prepareDocumentForEditing } from './kernel/picking'
import {
  blank,
  defaultLayout,
  defaultSizing,
  defaultTextStyle,
  node,
  paint,
  stroke,
  uid,
  validateDocument,
  type DesignDocument,
  type DesignNode,
} from './model'
import { planPasteOverSelection } from './paste-over-selection'
import { registerPendingEdit } from './pending-edits'
import { migrateCrossPageReparent } from './reparent-page-migration'
import {
  inheritSketchTypography,
  installSketchResources,
  syncInstanceOverrideTextStyle,
} from './sketch-library-resources'
import type { Typography } from './sketch-shared-style'

const editors: Editor[] = []
function makeEditor(doc: DesignDocument) {
  const ed = new Editor(doc)
  editors.push(ed)
  return ed
}

afterEach(() => {
  editors.splice(0).forEach(ed => ed.dispose())
  interfacePreference.reset()
})

function makeFakeHost() {
  const target = {} as Node
  const host = { contains: (candidate: Node | null) => candidate === target } as unknown as HTMLDivElement
  return { host, target }
}

function makeDoubleClickEvent(
  target: Node,
  mods: Partial<{ altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }> = {},
) {
  const preventDefault = vi.fn()
  const e = {
    button: 0,
    shiftKey: Boolean(mods.shiftKey),
    altKey: Boolean(mods.altKey),
    metaKey: Boolean(mods.metaKey),
    ctrlKey: Boolean(mods.ctrlKey),
    target,
    preventDefault,
  } as unknown as React.MouseEvent<HTMLDivElement>
  return { e, preventDefault }
}

// ── Issue #8034: paste-over-selection.ts ─────────────────────────────────────

describe('Issue #8034: paste-over-selection startNode, fail-closed container, invalid packet, and Figma Section paste', () => {
  test('1) cross-document paste-over of a prototype startNode strips duplicate startNode cleanly under en locale', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })

    const destDoc = blank('Destination')
    destDoc.schemaVersion = 40
    const existingStart = node('frame', 0, 0, 200, 150)
    const targetA = node('frame', 260, 0, 200, 150)
    const targetB = node('frame', 520, 0, 200, 150)
    destDoc.nodes = { [existingStart.id]: existingStart, [targetA.id]: targetA, [targetB.id]: targetB }
    destDoc.pages[0].children = [existingStart.id, targetA.id, targetB.id]
    destDoc.prototype = { startNode: existingStart.id, interactions: {} }

    const srcDoc = blank('Source')
    srcDoc.schemaVersion = 40
    const flowSource = node('frame', 10, 20, 120, 90)
    flowSource.name = 'FlowSource'
    srcDoc.nodes = { [flowSource.id]: flowSource }
    srcDoc.pages[0].children = [flowSource.id]
    srcDoc.prototype = { startNode: flowSource.id, interactions: {} }

    const srcEd = makeEditor(srcDoc)
    srcEd.select([flowSource.id])
    const packet = srcEd.exportClipboard()
    expect(packet).toBeTruthy()
    if (!packet) return

    const destEd = makeEditor(destDoc)
    const plan = planPasteOverSelection(destEd.state.doc, destEd.state.page, [targetA.id, targetB.id], packet, 'figma-like')
    expect(plan.selection).toHaveLength(2)
    expect(plan.document.prototype?.startNode).toBe(existingStart.id)
    expect(allParents(plan.document).get(plan.selection[0])).toBe(targetA.id)
    expect(allParents(plan.document).get(plan.selection[1])).toBe(targetB.id)
    expect(() => validateDocument(plan.document)).not.toThrow()
    expect(() => prepareDocumentForEditing(JSON.parse(JSON.stringify(plan.document)))).not.toThrow()
  })

  test('2) forbidden container destinations (component cycle & section inside frame) fail closed with localized pasteError instead of escaping to pageId', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })

    const doc = blank('Forbidden Destinations')
    doc.schemaVersion = 40
    const selfComp = node('frame', 0, 0, 200, 160)
    selfComp.name = 'SelfComp'
    selfComp.component = { variants: {}, properties: {} }
    const innerRect = node('rectangle', 20, 20, 60, 40)
    innerRect.name = 'InnerRect'
    selfComp.children = [innerRect.id]

    const targetA = node('frame', 260, 0, 200, 160)
    targetA.name = 'TargetA'
    const targetAChild = node('rectangle', 10, 10, 50, 40)
    targetAChild.name = 'TargetAChild'
    targetA.children = [targetAChild.id]

    const targetSection = node('section', 520, 0, 240, 180)
    targetSection.name = 'TargetSection'

    doc.nodes = {
      [selfComp.id]: selfComp,
      [innerRect.id]: innerRect,
      [targetA.id]: targetA,
      [targetAChild.id]: targetAChild,
      [targetSection.id]: targetSection,
    }
    doc.pages[0].children = [selfComp.id, targetA.id, targetSection.id]
    stampKeys(doc, selfComp.id)

    const ed = makeEditor(doc)
    // 2a: SelfComp pasted over its own child InnerRect -> component cycle -> fail closed
    ed.select([selfComp.id])
    const compPacket = ed.exportClipboard()
    expect(compPacket).toBeTruthy()
    if (!compPacket) return
    let compErr: (Error & { code?: string }) | undefined
    try {
      planPasteOverSelection(ed.state.doc, ed.state.page, [innerRect.id], compPacket, 'figma-like', ed)
    } catch (err) {
      compErr = err as Error & { code?: string }
    }
    expect(compErr).toBeInstanceOf(Error)
    expect(compErr?.code).toBe('invalid_input')
    expect(compErr?.message).toMatch(/cannot paste/i)

    // 2b: Section pasted over child of ordinary frame TargetA -> section cannot nest in frame -> fail closed
    ed.select([targetSection.id])
    const secPacket = ed.exportClipboard()
    expect(secPacket).toBeTruthy()
    if (!secPacket) return
    let secErr: (Error & { code?: string }) | undefined
    try {
      planPasteOverSelection(ed.state.doc, ed.state.page, [targetAChild.id], secPacket, 'figma-like', ed)
    } catch (err) {
      secErr = err as Error & { code?: string }
    }
    expect(secErr).toBeInstanceOf(Error)
    expect(secErr?.code).toBe('invalid_input')
    expect(secErr?.message).toMatch(/cannot paste/i)

    // Negative control: pasting an ordinary rectangle over [targetA, targetAChild] still works
    ed.select([innerRect.id])
    const rectPacket = ed.exportClipboard()
    expect(rectPacket).toBeTruthy()
    if (!rectPacket) return
    const okPlan = planPasteOverSelection(ed.state.doc, ed.state.page, [targetAChild.id], rectPacket, 'figma-like', ed)
    expect(allParents(okPlan.document).get(okPlan.selection[0])).toBe(targetA.id)
  })

  test('3) corrupted external forma-nodes packet with missing node throws localized pasteError with code instead of raw kernel Error', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const dest = blank('Dest')
    const anchor = node('rectangle', 10, 10, 40, 40)
    dest.nodes = { [anchor.id]: anchor }
    dest.pages[0].children = [anchor.id]
    const ed = makeEditor(dest)

    const corruptedDoc = blank('Corrupted')
    corruptedDoc.pages[0].children = ['missing-node-id']
    const corruptedPacket = JSON.stringify({
      format: 'forma-nodes',
      version: 1,
      roots: ['missing-node-id'],
      document: corruptedDoc,
    })

    let caught: (Error & { code?: string }) | undefined
    try {
      planPasteOverSelection(ed.state.doc, ed.state.page, [anchor.id], corruptedPacket, 'figma-like')
    } catch (err) {
      caught = err as Error & { code?: string }
    }
    expect(caught).toBeInstanceOf(Error)
    expect(caught?.code).toBe('invalid_input')
    expect(caught?.message).toMatch(/unsupported layer clipboard/i)
  })

  test('4) Figma paste-over onto selected Section pastes inside the Section while Sketch pastes as sibling', () => {
    const dest = blank('Section Paste')
    dest.schemaVersion = 40
    const section = node('section', 100, 100, 320, 240)
    section.name = 'TargetSection'
    dest.nodes = { [section.id]: section }
    dest.pages[0].children = [section.id]

    const src = blank('Source')
    const rect = node('rectangle', 0, 0, 60, 40)
    src.nodes = { [rect.id]: rect }
    src.pages[0].children = [rect.id]
    const srcEd = makeEditor(src)
    srcEd.select([rect.id])
    const packet = srcEd.exportClipboard()
    expect(packet).toBeTruthy()
    if (!packet) return

    const destEd = makeEditor(dest)
    const figmaPlan = planPasteOverSelection(destEd.state.doc, destEd.state.page, [section.id], packet, 'figma-like')
    expect(figmaPlan.selection).toHaveLength(1)
    expect(allParents(figmaPlan.document).get(figmaPlan.selection[0])).toBe(section.id)
    expect(figmaPlan.document.nodes[section.id].children).toEqual([figmaPlan.selection[0]])
    expect(() => validateDocument(figmaPlan.document)).not.toThrow()

    const sketchPlan = planPasteOverSelection(destEd.state.doc, destEd.state.page, [section.id], packet, 'sketch-like')
    expect(allParents(sketchPlan.document).get(sketchPlan.selection[0])).toBe(dest.pages[0].id)
    expect(sketchPlan.document.nodes[section.id].children).toEqual([])
  })
})

// ── Issue #8035: canvas-handle-double-click.ts ───────────────────────────────

describe('Issue #8035: canvas-handle-double-click localization, hidden/busy/pending guards, tap slop/TTL/distance, and Figma Grid auto-layout', () => {
  test('1) toggleFigmaAnchorSmoothing and toggleSketchCornerMaxRadius use en locale undo labels and block hidden layers, busy state, and failed pending edits', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Handle Guards')
    const hiddenGroup = node('group', 0, 0, 120, 120)
    hiddenGroup.visible = false
    const hiddenRect = node('rectangle', 10, 10, 80, 60)
    hiddenRect.radii = [4, 4, 4, 4]
    hiddenGroup.children = [hiddenRect.id]

    const visibleRect = node('rectangle', 200, 10, 80, 60)
    visibleRect.radii = [4, 4, 4, 4]

    const visibleVec = node('vector', 340, 10, 80, 60)
    visibleVec.network = {
      vertices: [
        { id: 'v0', x: 0, y: 30 },
        { id: 'v1', x: 40, y: 0 },
        { id: 'v2', x: 80, y: 30 },
      ],
      edges: [
        { id: 'e0', from: 'v0', to: 'v1' },
        { id: 'e1', from: 'v1', to: 'v2' },
      ],
      fillRule: 'evenodd',
    }

    doc.nodes = {
      [hiddenGroup.id]: hiddenGroup,
      [hiddenRect.id]: hiddenRect,
      [visibleRect.id]: visibleRect,
      [visibleVec.id]: visibleVec,
    }
    doc.pages[0].children = [hiddenGroup.id, visibleRect.id, visibleVec.id]

    const ed = makeEditor(doc)
    const v0 = ed.state.version

    // Hidden child inside hidden group must NOT be mutated
    toggleSketchCornerMaxRadius(ed, [hiddenRect.id])
    toggleFigmaAnchorSmoothing(ed, hiddenRect.id, 'v0')
    expect(ed.state.version).toBe(v0)
    expect(ed.state.doc.nodes[hiddenRect.id].radii).toEqual([4, 4, 4, 4])

    // Busy editor blocks mutations
    ed.set({ busy: true })
    toggleSketchCornerMaxRadius(ed, [visibleRect.id])
    toggleFigmaAnchorSmoothing(ed, visibleVec.id, 'v1')
    expect(ed.state.version).toBe(v0)
    ed.set({ busy: false })

    // Failing pending edit blocks mutations
    const failCommit = vi.fn(() => false)
    const unregisterFail = registerPendingEdit(ed, { dirty: () => true, commit: failCommit })
    toggleSketchCornerMaxRadius(ed, [visibleRect.id])
    toggleFigmaAnchorSmoothing(ed, visibleVec.id, 'v1')
    unregisterFail()
    expect(failCommit).toHaveBeenCalledTimes(2)
    expect(ed.state.version).toBe(v0)

    // Positive controls: visible unlocked targets succeed with English undo titles
    toggleSketchCornerMaxRadius(ed, [visibleRect.id])
    expect(ed.state.doc.nodes[visibleRect.id].radii[0]).toBeGreaterThan(4)
    expect(ed.state.message).toBe('Max Corner Radius')

    toggleFigmaAnchorSmoothing(ed, visibleVec.id, 'v1')
    expect(ed.state.doc.nodes[visibleVec.id].network?.curveModes?.v1).toBe('mirrored')
    expect(ed.state.message).toBe('Toggle Vector Anchor')
  })

  test('2) recordCanvasHandleTap allows 0.25px subpixel jitter, rejects >2px drag, enforces 500ms TTL and spatial distance threshold', () => {
    const doc = blank('Tap Pairing')
    const box = node('rectangle', 50, 50, 100, 80)
    doc.nodes = { [box.id]: box }
    doc.pages[0].children = [box.id]
    const ed = makeEditor(doc)
    ed.select([box.id])

    const makeDrag = (x: number, y: number) =>
      ({
        kind: 'resize',
        handle: 5,
        sampledMovement: false,
        ids: [box.id],
        originSelection: [box.id],
        screen: { x, y },
        session: ed.sessionGeneration,
        page: ed.state.page,
      }) as never
    const pointer = (timeStamp: number) => ({
      button: 0,
      shiftKey: false,
      altKey: false,
      metaKey: false,
      ctrlKey: false,
      timeStamp,
    })

    // 0.25px subpixel trackpad jitter is accepted
    const tap1 = recordCanvasHandleTap(null, makeDrag(100, 100), ed, 'figma', { x: 100.25, y: 100 }, pointer(1000))
    expect(tap1).not.toBeNull()
    expect(tap1?.paired).toBe(false)

    // >2px release slop is rejected as a drag, not a tap
    const dragged = recordCanvasHandleTap(null, makeDrag(100, 100), ed, 'figma', { x: 103, y: 100 }, pointer(1100))
    expect(dragged).toBeNull()

    // Second tap within 500ms and 6px pairs cleanly
    const pairedOk = recordCanvasHandleTap(tap1, makeDrag(100, 100), ed, 'figma', { x: 100.5, y: 100.25 }, pointer(1250))
    expect(pairedOk?.paired).toBe(true)

    // Second tap far apart in coordinates (100,100) -> (500,500) must NOT pair
    const farTap = recordCanvasHandleTap(tap1, makeDrag(500, 500), ed, 'figma', { x: 500, y: 500 }, pointer(1150))
    expect(farTap).not.toBeNull()
    expect(farTap?.paired).toBe(false)

    // Second tap after TTL (>500ms) at same coordinates must NOT pair
    const lateTap = recordCanvasHandleTap(tap1, makeDrag(100, 100), ed, 'figma', { x: 100, y: 100 }, pointer(1600))
    expect(lateTap).not.toBeNull()
    expect(lateTap?.paired).toBe(false)
  })

  test('3) Figma Grid Auto Layout frame double-click resizes to fit content, and handleCanvasHandleDoubleClick blocks hidden layers and commits pending edits', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Grid AutoLayout')
    doc.schemaVersion = 38
    const grid = node('frame', 20, 20, 200, 140)
    grid.name = 'GridFrame'
    grid.layout = {
      ...defaultLayout(),
      mode: 'grid',
      columns: 2,
      gap: 8,
      lineGap: 8,
      padding: [10, 10, 10, 10],
      gridColumns: [{ mode: 'flex', value: 1 }, { mode: 'hug' }],
    }
    grid.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
    const cells = [
      node('rectangle', 0, 0, 40, 30),
      node('rectangle', 0, 0, 40, 30),
      node('rectangle', 0, 0, 40, 30),
      node('rectangle', 0, 0, 40, 30),
    ]
    grid.children = cells.map(c => c.id)

    const hiddenGroup = node('group', 300, 20, 120, 120)
    hiddenGroup.visible = false
    const hiddenStack = node('frame', 0, 0, 120, 120)
    hiddenStack.layout = { ...defaultLayout(), mode: 'horizontal' }
    const hiddenChild = node('rectangle', 0, 0, 40, 30)
    hiddenStack.children = [hiddenChild.id]
    hiddenGroup.children = [hiddenStack.id]

    doc.nodes = {
      [grid.id]: grid,
      ...Object.fromEntries(cells.map(c => [c.id, c])),
      [hiddenGroup.id]: hiddenGroup,
      [hiddenStack.id]: hiddenStack,
      [hiddenChild.id]: hiddenChild,
    }
    doc.pages[0].children = [grid.id, hiddenGroup.id]

    const ed = makeEditor(doc)
    const { host, target } = makeFakeHost()
    const pointer = (t: number) => ({ button: 0, shiftKey: false, altKey: false, metaKey: false, ctrlKey: false, timeStamp: t })

    // Hidden stack double-click must be ignored (returns false, no preventDefault)
    ed.select([hiddenStack.id])
    const hiddenDrag = {
      kind: 'resize', handle: 2, sampledMovement: false,
      ids: [hiddenStack.id], originSelection: [hiddenStack.id],
      screen: { x: 350, y: 100 }, session: ed.sessionGeneration, page: ed.state.page,
    } as never
    const h1 = recordCanvasHandleTap(null, hiddenDrag, ed, 'figma', { x: 350, y: 100 }, pointer(100))
    const h2 = recordCanvasHandleTap(h1, hiddenDrag, ed, 'figma', { x: 350, y: 100 }, pointer(200))
    const { e: hiddenEvt, preventDefault: hiddenPrevent } = makeDoubleClickEvent(target)
    expect(handleCanvasHandleDoubleClick({
      tap: h2, e: hiddenEvt, point: { x: 350, y: 100 }, host, editor: ed, uiMode: 'figma',
      dragActive: false, pencilActive: false, originVisible: false, setOrigin: () => {}, editSketchAnchors: () => {},
    })).toBe(false)
    expect(hiddenPrevent).not.toHaveBeenCalled()

    // Failing pending edit prevents GridFrame fit-frame-content
    ed.select([grid.id])
    const gridDrag = {
      kind: 'resize', handle: 2, sampledMovement: false,
      ids: [grid.id], originSelection: [grid.id],
      screen: { x: 220, y: 160 }, session: ed.sessionGeneration, page: ed.state.page,
    } as never
    const g1 = recordCanvasHandleTap(null, gridDrag, ed, 'figma', { x: 220, y: 160 }, pointer(300))
    const g2 = recordCanvasHandleTap(g1, gridDrag, ed, 'figma', { x: 220, y: 160 }, pointer(450))
    const commitFail = vi.fn(() => false)
    const offFail = registerPendingEdit(ed, { dirty: () => true, commit: commitFail })
    const { e: blockedEvt, preventDefault: blockedPrevent } = makeDoubleClickEvent(target)
    expect(handleCanvasHandleDoubleClick({
      tap: g2, e: blockedEvt, point: { x: 220, y: 160 }, host, editor: ed, uiMode: 'figma',
      dragActive: false, pencilActive: false, originVisible: false, setOrigin: () => {}, editSketchAnchors: () => {},
    })).toBe(false)
    offFail()
    expect(commitFail).toHaveBeenCalledTimes(1)
    expect(blockedPrevent).not.toHaveBeenCalled()
    expect(ed.state.doc.nodes[grid.id].width).toBe(200)
    expect(ed.state.doc.nodes[grid.id].height).toBe(140)

    // Succeeding pending edit commits and GridFrame double-click hugs its 2x2 grid content (108x88)
    let pendingDirty = true
    const commitOk = vi.fn(() => {
      pendingDirty = false
      return true
    })
    const offOk = registerPendingEdit(ed, { dirty: () => pendingDirty, commit: commitOk })
    const { e: okEvt, preventDefault: okPrevent } = makeDoubleClickEvent(target)
    expect(handleCanvasHandleDoubleClick({
      tap: g2, e: okEvt, point: { x: 220, y: 160 }, host, editor: ed, uiMode: 'figma',
      dragActive: false, pencilActive: false, originVisible: false, setOrigin: () => {}, editSketchAnchors: () => {},
    })).toBe(true)
    offOk()
    expect(commitOk).toHaveBeenCalledTimes(1)
    expect(okPrevent).toHaveBeenCalledTimes(1)
    expect(ed.state.doc.nodes[grid.id].sizing).toMatchObject({ width: 'hug', height: 'hug' })
    expect(ed.state.doc.nodes[grid.id].width).toBe(108)
    expect(ed.state.doc.nodes[grid.id].height).toBe(88)
  })
})

// ── Issue #8036: reparent-page-migration.ts ──────────────────────────────────

describe('Issue #8036: cross-page reparent prototype pruning, split motion audio preservation, and 64-clip limit fail-closed', () => {
  const validAudioData = Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00\x01\x00\x01\x00\x80\xbb\x00\x00\x00\xee\x02\x00\x02\x00\x10\x00data\x00\x00\x00\x00', 'binary').toString('base64')

  function twoPageFixture() {
    const doc = blank('Cross Page Migration')
    doc.schemaVersion = 40
    const page1 = doc.pages[0]
    const page2 = { id: uid(), name: 'Page 2', children: [] as string[], background: page1.background }
    doc.pages.push(page2)

    const screenA = node('frame', 0, 0, 200, 160)
    const screenB = node('frame', 300, 40, 200, 160)
    const stayBox = node('rectangle', 20, 220, 60, 40)
    const connector = node('vector', 200, 80, 100, 40)
    connector.connector = {
      style: 'elbow',
      from: { nodeId: screenA.id, anchor: { x: 1, y: 0.5 }, point: { x: 200, y: 80 } },
      to: { nodeId: screenB.id, anchor: { x: 0.5, y: 0.5 }, point: { x: 400, y: 120 } },
    }
    doc.nodes = {
      [screenA.id]: screenA,
      [screenB.id]: screenB,
      [stayBox.id]: stayBox,
      [connector.id]: connector,
    }
    page1.children = [screenA.id, screenB.id, stayBox.id, connector.id]
    return { doc, page1, page2, screenA, screenB, stayBox, connector }
  }

  test('1 & 2) cross-page move prunes dangling navigate & migrated solo play-animation triggers while preserving split motion.audio/audioAssets', () => {
    const { doc, page1, page2, screenA, screenB, stayBox, connector } = twoPageFixture()
    const soloClip = createClip(doc, page1.id, [screenB.id])
    soloClip.name = 'SoloScreenBClip'
    const sharedClip = createClip(doc, page1.id, [stayBox.id, screenB.id])
    sharedClip.name = 'SharedClip'
    sharedClip.motion = {
      audioAssets: {
        bgm: { format: 'wav', data: validAudioData, durationMs: 5000 },
      },
      audio: [
        {
          id: 'aud-1',
          assetId: 'bgm',
          name: 'Click SFX',
          startMs: 0,
          offsetMs: 0,
          durationMs: 500,
          volume: 0.8,
          muted: false,
        },
      ],
    }
    doc.animations = [soloClip, sharedClip]
    doc.prototype = {
      interactions: {
        [screenA.id]: [
          {
            trigger: 'click',
            actions: [
              { kind: 'navigate', target: screenB.id },
              { kind: 'play-animation', clipId: soloClip.id },
              { kind: 'play-animation', clipId: sharedClip.id },
            ],
          },
        ],
        [screenB.id]: [
          {
            trigger: 'click',
            actions: [
              { kind: 'play-animation', clipId: soloClip.id },
              { kind: 'play-animation', clipId: sharedClip.id },
            ],
          },
        ],
      },
    }

    const before = structuredClone(doc)
    const beforeParents = allParents(before)
    const next = structuredClone(doc)
    // Move screenB from page1 to page2
    next.pages[0].children = next.pages[0].children.filter(id => id !== screenB.id)
    next.pages[1].children.push(screenB.id)

    migrateCrossPageReparent(before, next, beforeParents, [screenB.id], page2.id)

    // Negative control: connector unbinds screenB and keeps world center {400, 120}
    expect(next.nodes[connector.id].connector?.to.nodeId).toBeUndefined()
    expect(next.nodes[connector.id].connector?.to.point).toEqual({ x: 400, y: 120 })

    // 1) ScreenA's cross-page navigate(screenB) and play-animation(soloClip moved to page2) are pruned,
    //    while same-page play-animation(sharedClip staying on page1) is preserved.
    const screenAActions = next.prototype?.interactions[screenA.id]?.[0]?.actions ?? []
    expect(screenAActions).toEqual([{ kind: 'play-animation', clipId: sharedClip.id }])

    // ScreenB on page2 retains soloClip (now on page2) and remaps sharedClip -> splitClip
    const migratedSolo = next.animations?.find(c => c.id === soloClip.id)
    expect(migratedSolo?.pageId).toBe(page2.id)
    const splitClip = next.animations?.find(c => c.pageId === page2.id && c.id !== soloClip.id)
    expect(splitClip).toBeDefined()
    expect(next.prototype?.interactions[screenB.id]?.[0]?.actions).toEqual([
      { kind: 'play-animation', clipId: soloClip.id },
      { kind: 'play-animation', clipId: splitClip?.id },
    ])

    // 2) splitClip retains motion.audio and referenced motion.audioAssets
    expect(splitClip?.motion?.audio).toHaveLength(1)
    expect(splitClip?.motion?.audio?.[0]?.assetId).toBe('bgm')
    expect(splitClip?.motion?.audioAssets?.bgm).toEqual({ format: 'wav', data: validAudioData, durationMs: 5000 })
    expect(() => validateDocument(next)).not.toThrow()
    expect(() => prepareDocumentForEditing(JSON.parse(JSON.stringify(next)))).not.toThrow()
  })

  test('3) reaching the 64-clip limit fails closed with structured localized error without leaving stranded cross-page tracks', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const { doc, page1, page2, screenB, stayBox } = twoPageFixture()
    const sharedClip = createClip(doc, page1.id, [stayBox.id, screenB.id])
    sharedClip.name = 'SharedClip'
    doc.animations = [sharedClip]
    for (let i = 1; i < 64; i++) {
      const filler = createClip(doc, page1.id, [stayBox.id])
      filler.name = `Clip ${i}`
      doc.animations.push(filler)
    }
    expect(doc.animations).toHaveLength(64)

    const before = structuredClone(doc)
    const beforeParents = allParents(before)
    const next = structuredClone(doc)
    next.pages[0].children = next.pages[0].children.filter(id => id !== screenB.id)
    next.pages[1].children.push(screenB.id)
    const snapshotBeforeCall = structuredClone(next)

    let caught: (Error & { code?: string }) | undefined
    try {
      migrateCrossPageReparent(before, next, beforeParents, [screenB.id], page2.id)
    } catch (err) {
      caught = err as Error & { code?: string }
    }
    expect(caught).toBeInstanceOf(Error)
    expect(caught?.code).toBe('animation_clip_limit')
    expect(caught?.message).toMatch(/64/)
    // Atomic preflight: no partial mutation occurred before rejecting
    expect(next).toEqual(snapshotBeforeCall)
  })
})

// ── Issue #8037: sketch-library-resources.ts ─────────────────────────────────

describe('Issue #8037: sketch-library-resources swatch index, typography inheritance guards, and instance override resolution', () => {
  test('1) installSketchResources preserves unrelated swatches when updating an aliased swatch and localizes duplicate swatch errors', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const libId = uid()
    const swatchAId = uid().toUpperCase()
    const swatchBId = uid().toUpperCase()
    const localWireA = uid().toUpperCase()
    const localWireB = uid().toUpperCase()

    const system = emptySystem()
    system.collections[`${libId}/col`] = { name: 'Lib', modes: ['Default'], defaultMode: 'Default' }
    system.sketchContainers = {
      foreignSwatches: [
        {
          _class: 'MSImmutableForeignSwatch',
          do_objectID: uid().toUpperCase(),
          libraryID: libId.toUpperCase(),
          remoteSwatchID: swatchAId,
          localSwatch: { do_objectID: localWireA, name: 'Swatch A', value: { red: 1, green: 0, blue: 0, alpha: 1 } },
        },
        {
          _class: 'MSImmutableForeignSwatch',
          do_objectID: uid().toUpperCase(),
          libraryID: libId.toUpperCase(),
          remoteSwatchID: swatchBId,
          localSwatch: { do_objectID: localWireB, name: 'Swatch B', value: { red: 0, green: 0, blue: 1, alpha: 1 } },
        },
      ],
    }

    const libDoc = blank('Lib')
    libDoc.designSystem = {
      ...emptySystem(),
      collections: { col: { name: 'Lib', modes: ['Default'], defaultMode: 'Default' } },
      variables: {
        [swatchAId]: { name: 'Swatch A', kind: 'color', collection: 'col', values: { Default: '#00ff00' } },
        aliasA: { name: 'Swatch A Alias', kind: 'color', collection: 'col', values: { Default: '#00ff00' } },
      },
      sketchContainers: {
        sketchSwatchVariables: { [swatchAId]: swatchAId, aliasA: swatchAId },
        sharedSwatches: {
          objects: [{ do_objectID: swatchAId, name: 'Swatch A v2', value: { red: 0, green: 1, blue: 0, alpha: 1 } }],
        },
      },
    }
    const pkg = { id: libId, name: 'Lib', version: '2.0.0', digest: 'd2', document: libDoc } as unknown as LibraryPackage

    // First update with 2 keys mapped to swatchAId must NOT overwrite swatchB at index 1
    installSketchResources(system, pkg)
    const swatches = system.sketchContainers?.foreignSwatches as Array<{ remoteSwatchID: string; localSwatch: { do_objectID: string; name: string } }>
    expect(swatches).toHaveLength(2)
    expect(swatches[0].remoteSwatchID).toBe(swatchAId)
    expect(swatches[0].localSwatch.do_objectID).toBe(localWireA)
    expect(swatches[0].localSwatch.name).toBe('Swatch A v2')
    expect(swatches[1].remoteSwatchID).toBe(swatchBId)
    expect(swatches[1].localSwatch.do_objectID).toBe(localWireB)

    // Subsequent library update must still succeed cleanly
    expect(() => installSketchResources(system, pkg)).not.toThrow()

    // Duplicate remoteSwatchID throws localized English error in en locale
    const latestSwatches = system.sketchContainers?.foreignSwatches as Array<Record<string, unknown>>
    latestSwatches.push({
      remoteSwatchID: swatchAId,
      localSwatch: { do_objectID: uid().toUpperCase(), name: 'Dup' },
      libraryID: libId.toUpperCase(),
    })
    expect(() => installSketchResources(system, pkg)).toThrow(/not unique/i)
  })

  test('2) inheritSketchTypography guards manual paragraphSpacing/paragraphIndent/lineHeightPixels/lineHeightAuto, keeps multi-fills, and preserves per-run underline', () => {
    const text = node('text', 0, 0, 200, 60)
    text.text = 'Hello World'
    text.fontSize = 16
    text.fills = [paint('#000000'), paint('#ff00ff')]
    text.textStyle = {
      ...defaultTextStyle(),
      weight: 700,
      paragraphSpacing: 24,
      paragraphIndent: 32,
      lineHeightAuto: false,
      lineHeightPixels: 40,
    }
    text.textRuns = [
      { start: 0, end: 6 },
      { start: 6, end: 11, underline: true },
    ]

    const fromStyle: Typography = {
      ...defaultTextStyle(),
      fontSize: 16,
      weight: 400,
      paragraphSpacing: 8,
      paragraphIndent: 4,
      lineHeightAuto: false,
      lineHeightPixels: 20,
      color: '#000000',
      includeColor: false,
      underline: false,
    }
    const toStyle: Typography = {
      ...defaultTextStyle(),
      fontSize: 18,
      weight: 600,
      paragraphSpacing: 12,
      paragraphIndent: 10,
      lineHeightAuto: false,
      lineHeightPixels: 24,
      color: '#112233',
      includeColor: true,
      underline: undefined,
    }

    inheritSketchTypography(text, fromStyle, toStyle)

    // Manual overrides preserved
    expect(text.textStyle?.weight).toBe(700)
    expect(text.textStyle?.paragraphSpacing).toBe(24)
    expect(text.textStyle?.paragraphIndent).toBe(32)
    expect(text.textStyle?.lineHeightPixels).toBe(40)
    expect(text.textStyle?.lineHeightAuto).toBe(false)
    // Base fill updated while stacked fill[1] is preserved
    expect(text.fills).toHaveLength(2)
    expect(text.fills[0].color).toBe('#112233')
    expect(text.fills[1].color).toBe('#ff00ff')
    // Local per-run underline on "World" preserved
    expect(text.textRuns?.[1]?.underline).toBe(true)

    // Positive control: inherited (non-overridden) text node inherits all updated fields
    const inherited = node('text', 0, 0, 200, 60)
    inherited.text = 'Hello'
    inherited.fontSize = 16
    inherited.fills = [paint('#000000')]
    inherited.textStyle = {
      ...defaultTextStyle(),
      weight: 400,
      paragraphSpacing: 8,
      paragraphIndent: 4,
      lineHeightAuto: false,
      lineHeightPixels: 20,
    }
    inheritSketchTypography(inherited, fromStyle, toStyle)
    expect(inherited.textStyle?.weight).toBe(600)
    expect(inherited.textStyle?.paragraphSpacing).toBe(12)
    expect(inherited.textStyle?.paragraphIndent).toBe(10)
    expect(inherited.textStyle?.lineHeightPixels).toBe(24)
  })

  test('3) syncInstanceOverrideTextStyle ignores unresolvable override keys and resolves id fallback when componentKey is present', () => {
    const doc = blank('Override Text Sync')
    const comp = node('frame', 0, 0, 120, 40)
    comp.component = { variants: {}, properties: {} }
    const label = node('text', 0, 0, 100, 20)
    label.text = 'Label'
    label.fontSize = 16
    label.componentKey = 'label-key'
    comp.children = [label.id]
    doc.nodes = { [comp.id]: comp, [label.id]: label }
    doc.pages[0].children = [comp.id]

    const instId = insertInstance(doc, comp.id, doc.pages[0].id, { x: 200, y: 0 })
    const inst = doc.nodes[instId]
    if (!inst.instance) throw new Error('expected instance')
    inst.instance.overrides['non-existent-key'] = { fontSize: 16 }
    inst.instance.overrides[label.id] = { fontSize: 16 }

    const from: Typography = { ...defaultTextStyle(), fontSize: 16, color: '#000000' }
    const to: Typography = { ...defaultTextStyle(), fontSize: 28, color: '#222222' }

    // Unresolvable override key must NOT be mutated
    syncInstanceOverrideTextStyle(doc, inst, 'non-existent-key', from, to)
    expect(inst.instance.overrides['non-existent-key'].fontSize).toBe(16)

    // Fallback match by n.id even when label.componentKey is set must sync cleanly
    syncInstanceOverrideTextStyle(doc, inst, label.id, from, to)
    expect(inst.instance.overrides[label.id].fontSize).toBe(28)
  })
})

// ── Issue #8038: clipboard-core.ts ───────────────────────────────────────────

describe('Issue #8038: clipboard-core portable doc names, hidden/instanceOrigin property paste, and swapped nested instance lift', () => {
  test('1) parsePortablePacket accepts valid forma-nodes packets with English or custom document names', () => {
    const doc = blank('Source')
    const rect = node('rectangle', 10, 20, 80, 50)
    doc.nodes = { [rect.id]: rect }
    doc.pages[0].children = [rect.id]

    for (const docName of ['Clipboard', 'My Custom Design', '剪贴板']) {
      const sel = selectedDocument(doc, [rect.id], docName)
      const packet = JSON.stringify({ format: 'forma-nodes', version: 1, ...sel })
      const parsed = parsePortablePacket(packet)
      expect(parsed.roots).toEqual([rect.id])
      const target = blank('Target')
      const plan = planNodePaste(target, packet, { pageId: target.pages[0].id, mode: 'inPlace' })
      expect(plan.createdRoots).toHaveLength(1)
    }
  })

  test('2 & 3) planPropertyPaste rejects hidden layers and routes instanceOrigin through overrides; captureNodeGraph folds swapComponent into componentId', () => {
    const doc = blank('Components & Hidden')
    doc.schemaVersion = 40

    const srcRect = node('rectangle', 0, 0, 50, 50)
    srcRect.fills = [paint('#2563eb')]

    const hiddenGroup = node('group', 100, 0, 80, 80)
    hiddenGroup.visible = false
    const hiddenTarget = node('rectangle', 10, 10, 40, 40)
    hiddenTarget.fills = [paint('#111111')]
    hiddenGroup.children = [hiddenTarget.id]

    const innerComp = node('frame', 0, 200, 80, 60)
    innerComp.name = 'InnerComp'
    innerComp.component = { variants: {}, properties: {} }
    innerComp.fills = [paint('#cccccc')]

    const swappedComp = node('frame', 120, 200, 80, 60)
    swappedComp.name = 'SwappedComp'
    swappedComp.component = { variants: {}, properties: {} }
    swappedComp.fills = [paint('#10b981')]

    const outerComp = node('frame', 260, 200, 140, 100)
    outerComp.name = 'OuterComp'
    outerComp.component = { variants: {}, properties: {} }

    doc.nodes = {
      [srcRect.id]: srcRect,
      [hiddenGroup.id]: hiddenGroup,
      [hiddenTarget.id]: hiddenTarget,
      [innerComp.id]: innerComp,
      [swappedComp.id]: swappedComp,
      [outerComp.id]: outerComp,
    }
    doc.pages[0].children = [srcRect.id, hiddenGroup.id, innerComp.id, swappedComp.id, outerComp.id]

    // Insert InnerComp instance as a child slot inside OuterComp
    const slotInstId = insertInstance(doc, innerComp.id, doc.pages[0].id, { x: 10, y: 10 })
    doc.pages[0].children = doc.pages[0].children.filter(id => id !== slotInstId)
    doc.nodes[slotInstId].componentKey = 'slot1'
    outerComp.children = [slotInstId]
    stampKeys(doc, outerComp.id)

    // Insert OuterComp instance and swap slot1 -> SwappedComp
    const outerInstId = insertInstance(doc, outerComp.id, doc.pages[0].id, { x: 460, y: 200 })
    const ed = makeEditor(doc)
    ed.change('Swap nested slot', draft => {
      const inst = draft.nodes[outerInstId]?.instance
      if (inst) inst.overrides.slot1 = { swapComponent: swappedComp.id }
    })

    const syncedDoc = ed.state.doc
    const syncedSlot = Object.values(syncedDoc.nodes).find(
      n => n.instanceOrigin?.owner === outerInstId && n.instanceOrigin.key === 'slot1',
    )
    expect(syncedSlot).toBeDefined()
    if (!syncedSlot) return

    const propPacket = serializePropertyPacket(syncedDoc, [srcRect.id], 'fills')
    const snapshotBefore = JSON.stringify(syncedDoc)

    // 2a: Hidden target (or batch containing hidden target) is rejected atomically
    expect(() => planPropertyPaste(syncedDoc, propPacket, [hiddenTarget.id])).toThrow(/Hidden/)
    expect(() => planPropertyPaste(syncedDoc, propPacket, [hiddenTarget.id, syncedSlot.id])).toThrow(/Hidden/)
    expect(JSON.stringify(syncedDoc)).toBe(snapshotBefore)

    // 2b: Visible instanceOrigin target routes fills to host instance overrides without mutating derived node body
    const beforeSlotFills = structuredClone(syncedSlot.fills)
    const instPlan = planPropertyPaste(syncedDoc, propPacket, [syncedSlot.id])
    expect(instPlan.candidate.nodes[outerInstId].instance?.overrides.slot1?.fills).toEqual([
      expect.objectContaining({ color: '#2563eb' }),
    ])
    expect(instPlan.candidate.nodes[outerInstId].instance?.overrides.slot1?.swapComponent).toBe(swappedComp.id)
    expect(instPlan.candidate.nodes[syncedSlot.id].fills).toEqual(beforeSlotFills)

    // 3: captureNodeGraph lifting swapped nested instance merges swapComponent into componentId and omits $root.swapComponent
    const lifted = captureNodeGraph(syncedDoc, [syncedSlot.id])
    const liftedNode = lifted.nodes[syncedSlot.id]
    expect(liftedNode.instanceOrigin).toBeUndefined()
    expect(liftedNode.instance?.componentId).toBe(swappedComp.id)
    expect(liftedNode.instance?.overrides.$root?.swapComponent).toBeUndefined()
  })
})

// ── Issue #8050: animation-rebase.ts ─────────────────────────────────────────

describe('Issue #8050: animation-rebase vectorGeometry scaling, kindChanged property cleanup, motionPath/localShift sync, and singular matrix fail-closed', () => {
  test('1, 2, 3) rebaseNodeLocalGeometryAnimations scales vectorGeometry, cleans layoutGap/properties.radii/strokes.sideWeights, applies localShift linear part, and syncs motionPath', () => {
    const doc = blank('Animation Rebase')
    doc.schemaVersion = 40
    const box = node('frame', 100, 100, 100, 50)
    box.radii = [12, 12, 12, 12]
    box.layout = { ...defaultLayout(), mode: 'horizontal', gap: 16 }
    box.strokes = [{ ...stroke('#111111', 2), sideWeights: [2, 0, 2, 0], strokeSide: 'top' }]
    doc.nodes = { [box.id]: box }
    doc.pages[0].children = [box.id]

    const clip = createClip(doc, doc.pages[0].id, [box.id])
    const track = clip.tracks[0]
    track.keyframes[0].value.layoutGap = 16
    track.keyframes[1].value.width = 200
    track.keyframes[1].value.height = 100
    track.keyframes[1].value.transform = [1, 0, 0, 1, 300, 100]
    track.keyframes[1].value.layoutGap = 24
    track.properties = {
      position: [
        { timeMs: 0, value: { x: 100, y: 100 }, easing: easeInOut },
        { timeMs: clip.durationMs, value: { x: 300, y: 100 }, easing: { kind: 'linear' } },
      ],
      size: [
        { timeMs: 0, value: { width: 100, height: 50 }, easing: easeInOut },
        { timeMs: clip.durationMs, value: { width: 200, height: 100 }, easing: { kind: 'linear' } },
      ],
      radii: [
        { timeMs: 0, value: [12, 12, 12, 12], easing: easeInOut },
        { timeMs: clip.durationMs, value: [20, 20, 20, 20], easing: { kind: 'linear' } },
      ],
      strokes: [
        {
          timeMs: 0,
          value: [{ ...stroke('#111111', 2), sideWeights: [2, 0, 2, 0], strokeSide: 'top' }],
          easing: easeInOut,
        },
      ],
    }
    track.motionPath = {
      points: [
        { x: 100, y: 100, outX: 160, outY: 100 },
        { x: 300, y: 100, inX: 240, inY: 100 },
      ],
    }
    doc.animations = [clip]

    const previous: DesignNode = structuredClone(box)
    const next: DesignNode = structuredClone(box)
    next.kind = 'vector'
    next.width = 80
    next.height = 50
    next.transform = [1, 0, 0, 1, 120, 100] // local origin shifted +20 along X
    next.radii = [0, 0, 0, 0]
    delete next.layout
    next.vectorGeometry = {
      fillRule: 'evenodd',
      fill: [{ move: [0, 0] }, { line: [80, 0] }, { line: [80, 50] }, { line: [0, 50] }, 'close'],
      stroke: [{ move: [0, 0] }, { line: [80, 50] }],
      cornerSource: {
        network: {
          vertices: [{ id: 'v0', x: 0, y: 0 }, { id: 'v1', x: 80, y: 50 }],
          edges: [{ id: 'e0', from: 'v0', to: 'v1' }],
          fillRule: 'evenodd',
        },
        radii: [0, 0],
        smoothing: 0,
        scale: [1, 1],
      },
    }
    doc.nodes[box.id] = next

    rebaseNodeLocalGeometryAnimations(doc, previous, next)

    // 1) vectorGeometry scaled by (nextW / next.width, nextH / next.height) = (2, 2) on kf[1]
    expect(track.keyframes[1].value.width).toBe(160)
    expect(track.keyframes[1].value.height).toBe(100)
    expect(track.keyframes[1].value.vectorGeometry?.fill[2]).toEqual({ line: [160, 100] })
    expect(track.keyframes[1].value.vectorGeometry?.stroke?.[1]).toEqual({ line: [160, 100] })
    expect(track.keyframes[1].value.vectorGeometry?.cornerSource?.scale).toEqual([2, 2])

    // 2) layoutGap, properties.radii, and properties.strokes[].sideWeights/strokeSide cleared on kindChanged -> vector
    expect(track.keyframes[0].value.layoutGap).toBeUndefined()
    expect(track.keyframes[1].value.layoutGap).toBeUndefined()
    expect(track.properties?.radii).toBeUndefined()
    expect(track.properties?.strokes?.[0]?.value[0]?.sideWeights).toBeUndefined()
    expect(track.properties?.strokes?.[0]?.value[0]?.strokeSide).toBeUndefined()

    // 3) motionPath stays synchronized with scaled keyframes and properties.position (+20 at kf0, +40 at kf1)
    expect(track.keyframes[0].value.transform[4]).toBe(120)
    expect(track.keyframes[1].value.transform[4]).toBe(340)
    expect(track.properties?.position?.[0]?.value.x).toBe(120)
    expect(track.properties?.position?.[1]?.value.x).toBe(340)
    expect(track.motionPath?.points[0]?.x).toBe(120)
    expect(track.motionPath?.points[0]?.outX).toBe(180)
    expect(track.motionPath?.points[1]?.x).toBe(340)
    expect(track.motionPath?.points[1]?.inX).toBe(280)

    // 3b) localShift linear rotation component is preserved on keyframes and properties.rotation
    const rotDoc = blank('Local Linear Shift')
    const rBox = node('rectangle', 0, 0, 100, 50)
    rotDoc.nodes = { [rBox.id]: rBox }
    rotDoc.pages[0].children = [rBox.id]
    const rotClip = createClip(rotDoc, rotDoc.pages[0].id, [rBox.id])
    rotClip.tracks[0].properties = {
      rotation: [{ timeMs: 0, value: 45, easing: { kind: 'linear' } }],
    }
    rotDoc.animations = [rotClip]
    const prevRot = structuredClone(rBox)
    const nextRot = structuredClone(rBox)
    nextRot.transform = [0, 1, -1, 0, 0, 0] // +90 deg local rotation
    rotDoc.nodes[rBox.id] = nextRot
    rebaseNodeLocalGeometryAnimations(rotDoc, prevRot, nextRot)
    expect(rotClip.tracks[0].keyframes[0].value.transform.slice(0, 4)).toEqual([0, 1, -1, 0])
    expect(rotClip.tracks[0].properties?.rotation?.[0]?.value).toBeCloseTo(135, 8)
  })

  test('4) parentRebaseMatrix, rebaseAnimationTracksForReparent, and rebaseNodeAnimations fail closed on singular or non-finite matrices', () => {
    expect(parentRebaseMatrix([0, 0, 0, 0, 0, 0], [1, 0, 0, 1, 0, 0])).toBeNull()
    expect(parentRebaseMatrix([Number.NaN, 0, 0, 1, 0, 0], [1, 0, 0, 1, 0, 0])).toBeNull()
    expect(parentRebaseMatrix([1, 0, 0, 1, 0, 0], [0, 0, 0, 0, 0, 0])).toBeNull()

    const doc = blank('Singular Guard')
    const box = node('rectangle', 100, 50, 80, 40)
    doc.nodes = { [box.id]: box }
    doc.pages[0].children = [box.id]
    const clip = createClip(doc, doc.pages[0].id, [box.id])
    const track = clip.tracks[0]
    track.keyframes[1].value.transform = [1, 0, 0, 1, 340, 120]
    track.properties = {
      position: [
        { timeMs: 0, value: { x: 100, y: 50 }, easing: easeInOut },
        { timeMs: clip.durationMs, value: { x: 340, y: 120 }, easing: { kind: 'linear' } },
      ],
    }
    track.motionPath = {
      points: [
        { x: 100, y: 50 },
        { x: 340, y: 120 },
      ],
    }
    doc.animations = [clip]

    const beforeTrack = structuredClone(track)
    rebaseAnimationTracksForReparent(doc, new Map([[box.id, [0, 0, 0, 0, 0, 0]]]))
    expect(track).toEqual(beforeTrack)

    rebaseNodeAnimations(doc, [box.id], [Number.NaN, 0, 0, 1, 0, 0])
    expect(track).toEqual(beforeTrack)
  })
})
