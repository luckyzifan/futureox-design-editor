import { afterEach, describe, expect, test } from 'vitest'
import { resolveFrameResizePatches } from './canvas-gesture-resize'
import type { Drag } from './canvas-types'
import { duplicateGraph } from './duplicate-graph'
import { Editor } from './engine'
import { sliceExportTarget } from './export'
import { interfacePreference } from './interface-preference'
import { restoreCanvasDropSizing } from './layout-sizing'
import {
  blank,
  defaultSizing,
  node,
  paint,
  validateDocument,
  type DesignDocument,
  type DesignNode,
  type Sizing,
} from './model'
import { duplicatePagesAtomic } from './page-batch-commands'
import { setSketchFrameAdjustsContent, sketchFrameAdjustsContent } from './sketch-frame-resize'
import { setSketchNodeBinding } from './sketch-node-bindings'
import {
  hasScrubbyZoomActivated,
  resolveCanvasZoomRelease,
  updateCanvasZoomDrag,
} from './sketch-scrubby-zoom'
import {
  readSliceIncludedLayerIds,
  readSliceLayerMode,
  setSliceLayerMode,
} from './slice-export-layers'

const editors: Editor[] = []

afterEach(() => {
  interfacePreference.reset()
  while (editors.length) editors.pop()?.dispose()
})

function makeSliceFixture(): {
  doc: DesignDocument
  frame: DesignNode
  icon: DesignNode
  group: DesignNode
  badge: DesignNode
  slice: DesignNode
  external: DesignNode
} {
  const doc = blank('SliceCloneRemap')
  doc.schemaVersion = 42
  const frame = node('frame', 20, 20, 200, 160)
  frame.name = 'CardFrame'
  const icon = node('rectangle', 10, 10, 48, 48)
  icon.name = 'TargetIcon'
  icon.fills = [paint('#ff3333')]
  const group = node('group', 80, 10, 60, 60)
  group.name = 'NestedGroup'
  const badge = node('ellipse', 8, 8, 24, 24)
  badge.name = 'NestedBadge'
  badge.fills = [paint('#3366ff')]
  group.children = [badge.id]
  const slice = node('slice', 0, 0, 160, 120)
  slice.name = 'CardSlice'
  frame.children = [icon.id, group.id, slice.id]

  const external = node('rectangle', 300, 20, 40, 40)
  external.name = 'ExternalLayer'
  external.fills = [paint('#22aa55')]

  doc.nodes = {
    [frame.id]: frame,
    [icon.id]: icon,
    [group.id]: group,
    [badge.id]: badge,
    [slice.id]: slice,
    [external.id]: external,
  }
  doc.pages[0].children = [frame.id, external.id]
  setSliceLayerMode(doc, slice, 2, [icon.id, badge.id])
  validateDocument(doc)
  return { doc, frame, icon, group, badge, slice, external }
}

function collectSubtree(doc: DesignDocument, roots: readonly string[]): Record<string, DesignNode> {
  const nodes: Record<string, DesignNode> = {}
  const stack = [...roots]
  while (stack.length) {
    const id = stack.pop()
    if (!id || nodes[id]) continue
    const item = doc.nodes[id]
    if (!item) continue
    nodes[id] = structuredClone(item)
    for (const childId of item.children) stack.push(childId)
  }
  return nodes
}

function findChildByName(doc: DesignDocument, containerId: string, name: string): DesignNode | undefined {
  const stack = [...(doc.nodes[containerId]?.children ?? [])]
  while (stack.length) {
    const id = stack.pop()
    if (!id) continue
    const current = doc.nodes[id]
    if (!current) continue
    if (current.name === name) return current
    for (const childId of current.children) stack.push(childId)
  }
  return undefined
}

function makeZoomDrag(start = { x: 200, y: 150 }, view = { x: 0, y: 0, zoom: 1 }): Drag {
  return {
    pointerId: 1,
    session: 1,
    page: 'page-1',
    kind: 'zoom',
    start: { ...start },
    screen: { ...start },
    view: { ...view },
    ids: [],
    matrices: {},
    box: { x: 0, y: 0, width: 0, height: 0 },
    originSelection: [],
  }
}

describe('Issue #7397 — Slice sketchExportIncludedLayerIds remapping across all clone pipelines', () => {
  test('copy/paste (same page, cross-page, and cross-document) remaps sketchExportIncludedLayerIds to copied targets', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const { doc, frame, icon, badge, slice } = makeSliceFixture()
    const editor = new Editor(doc)
    editors.push(editor)

    // 1) Same-page copy/paste of a frame containing target layers + slice.
    editor.select([frame.id])
    editor.copy(false)
    editor.paste(false)

    const afterSamePage = editor.state.doc
    const pastedFrameId = editor.state.selection[0]
    expect(pastedFrameId).toBeDefined()
    expect(pastedFrameId).not.toBe(frame.id)
    const pastedIcon = findChildByName(afterSamePage, pastedFrameId, 'TargetIcon')
    const pastedBadge = findChildByName(afterSamePage, pastedFrameId, 'NestedBadge')
    const pastedSlice = findChildByName(afterSamePage, pastedFrameId, 'CardSlice')
    expect(pastedIcon).toBeDefined()
    expect(pastedBadge).toBeDefined()
    expect(pastedSlice).toBeDefined()
    if (pastedIcon && pastedBadge && pastedSlice) {
      expect(readSliceLayerMode(afterSamePage, pastedSlice)).toBe(2)
      expect(readSliceIncludedLayerIds(afterSamePage, pastedSlice)).toEqual([pastedIcon.id, pastedBadge.id])
      expect(sliceExportTarget(afterSamePage, pastedSlice.id).includedLayerIds).toEqual([pastedIcon.id, pastedBadge.id])
    }
    // Original slice remains intact.
    expect(readSliceIncludedLayerIds(afterSamePage, afterSamePage.nodes[slice.id])).toEqual([icon.id, badge.id])
    validateDocument(afterSamePage)

    // 2) Cross-page copy/paste: switch to a new empty page and paste.
    editor.addPage()
    editor.paste(false)
    const afterCrossPage = editor.state.doc
    const page2FrameId = editor.state.selection[0]
    const page2Icon = findChildByName(afterCrossPage, page2FrameId, 'TargetIcon')
    const page2Badge = findChildByName(afterCrossPage, page2FrameId, 'NestedBadge')
    const page2Slice = findChildByName(afterCrossPage, page2FrameId, 'CardSlice')
    expect(page2Icon).toBeDefined()
    expect(page2Badge).toBeDefined()
    expect(page2Slice).toBeDefined()
    if (page2Icon && page2Badge && page2Slice) {
      expect(readSliceIncludedLayerIds(afterCrossPage, page2Slice)).toEqual([page2Icon.id, page2Badge.id])
      expect(sliceExportTarget(afterCrossPage, page2Slice.id).includedLayerIds).toEqual([page2Icon.id, page2Badge.id])
    }
    validateDocument(afterCrossPage)

    // 3) Cross-document OS clipboard export -> import -> paste.
    editor.set({ page: afterCrossPage.pages[0].id })
    editor.select([frame.id])
    const encoded = editor.exportClipboard()
    expect(encoded).not.toBeNull()
    const targetDoc = blank('TargetDoc')
    targetDoc.schemaVersion = 42
    const targetEditor = new Editor(targetDoc)
    editors.push(targetEditor)
    if (encoded) targetEditor.importClipboard(encoded)
    targetEditor.paste(false)
    const afterExternal = targetEditor.state.doc
    const extFrameId = targetEditor.state.selection[0]
    const extIcon = findChildByName(afterExternal, extFrameId, 'TargetIcon')
    const extBadge = findChildByName(afterExternal, extFrameId, 'NestedBadge')
    const extSlice = findChildByName(afterExternal, extFrameId, 'CardSlice')
    expect(extIcon).toBeDefined()
    expect(extBadge).toBeDefined()
    expect(extSlice).toBeDefined()
    if (extIcon && extBadge && extSlice) {
      expect(extIcon.id).not.toBe(icon.id)
      expect(readSliceIncludedLayerIds(afterExternal, extSlice)).toEqual([extIcon.id, extBadge.id])
      expect(sliceExportTarget(afterExternal, extSlice.id).includedLayerIds).toEqual([extIcon.id, extBadge.id])
    }
    validateDocument(afterExternal)
  })

  test('duplicatePage, duplicatePagesAtomic, moveDuplication, duplicate, and direct duplicateGraph all remap slice includedLayerIds', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const { doc, frame, icon, badge, slice, external } = makeSliceFixture()
    // Also include external page sibling in the slice so page duplication remaps cross-frame page siblings too.
    setSliceLayerMode(doc, slice, 2, [icon.id, badge.id, external.id])
    validateDocument(doc)

    const editor = new Editor(doc)
    editors.push(editor)

    // 1) editor.duplicatePage()
    expect(editor.duplicatePage(doc.pages[0].id, 'sketch')).toBe(true)
    const afterDupPage = editor.state.doc
    expect(afterDupPage.pages).toHaveLength(2)
    const page2 = afterDupPage.pages[1]
    const page2FrameId = page2.children.find(id => afterDupPage.nodes[id]?.name === 'CardFrame')
    const page2ExternalId = page2.children.find(id => afterDupPage.nodes[id]?.name === 'ExternalLayer')
    expect(page2FrameId).toBeDefined()
    expect(page2ExternalId).toBeDefined()
    if (page2FrameId && page2ExternalId) {
      const page2Icon = findChildByName(afterDupPage, page2FrameId, 'TargetIcon')
      const page2Badge = findChildByName(afterDupPage, page2FrameId, 'NestedBadge')
      const page2Slice = findChildByName(afterDupPage, page2FrameId, 'CardSlice')
      expect(page2Icon).toBeDefined()
      expect(page2Badge).toBeDefined()
      expect(page2Slice).toBeDefined()
      if (page2Icon && page2Badge && page2Slice) {
        expect(page2Icon.id).not.toBe(icon.id)
        expect(page2ExternalId).not.toBe(external.id)
        expect(readSliceIncludedLayerIds(afterDupPage, page2Slice)).toEqual([
          page2Icon.id,
          page2Badge.id,
          page2ExternalId,
        ])
        expect(sliceExportTarget(afterDupPage, page2Slice.id).includedLayerIds).toEqual([
          page2Icon.id,
          page2Badge.id,
          page2ExternalId,
        ])
      }
    }
    validateDocument(afterDupPage)

    // 2) duplicatePagesAtomic (batch page duplicate)
    expect(duplicatePagesAtomic(editor, [afterDupPage.pages[0].id, afterDupPage.pages[1].id], 'sketch')).toBe(true)
    const afterBatch = editor.state.doc
    expect(afterBatch.pages).toHaveLength(4)
    for (const page of afterBatch.pages) {
      const pFrameId = page.children.find(id => afterBatch.nodes[id]?.name === 'CardFrame')
      const pExtId = page.children.find(id => afterBatch.nodes[id]?.name === 'ExternalLayer')
      expect(pFrameId).toBeDefined()
      expect(pExtId).toBeDefined()
      if (!pFrameId || !pExtId) continue
      const pIcon = findChildByName(afterBatch, pFrameId, 'TargetIcon')
      const pBadge = findChildByName(afterBatch, pFrameId, 'NestedBadge')
      const pSlice = findChildByName(afterBatch, pFrameId, 'CardSlice')
      expect(pIcon && pBadge && pSlice).toBeTruthy()
      if (pIcon && pBadge && pSlice) {
        expect(readSliceIncludedLayerIds(afterBatch, pSlice)).toEqual([pIcon.id, pBadge.id, pExtId])
        expect(sliceExportTarget(afterBatch, pSlice.id).includedLayerIds).toEqual([pIcon.id, pBadge.id, pExtId])
      }
    }
    validateDocument(afterBatch)

    // 3) editor.moveDuplication (Option-drag duplicate)
    editor.set({ page: afterBatch.pages[0].id })
    editor.select([frame.id])
    editor.begin('Option drag duplicate')
    const movedCopyRoots = editor.moveDuplication(true, [frame.id])
    const afterMoveDup = editor.state.doc
    const movedIcon = findChildByName(afterMoveDup, movedCopyRoots[0], 'TargetIcon')
    const movedBadge = findChildByName(afterMoveDup, movedCopyRoots[0], 'NestedBadge')
    const movedSlice = findChildByName(afterMoveDup, movedCopyRoots[0], 'CardSlice')
    expect(movedIcon && movedBadge && movedSlice).toBeTruthy()
    if (movedIcon && movedBadge && movedSlice) {
      // in-frame targets remapped; uncopied page sibling `external` stays pointed at `external.id`.
      expect(readSliceIncludedLayerIds(afterMoveDup, movedSlice)).toEqual([
        movedIcon.id,
        movedBadge.id,
        external.id,
      ])
    }
    editor.cancel()

    // 4) editor.duplicate (Cmd+D) still remaps cleanly without double-mutation issues
    editor.select([frame.id])
    editor.duplicate()
    const afterCmdD = editor.state.doc
    const cmdDFrameId = editor.state.selection[0]
    const cmdDIcon = findChildByName(afterCmdD, cmdDFrameId, 'TargetIcon')
    const cmdDBadge = findChildByName(afterCmdD, cmdDFrameId, 'NestedBadge')
    const cmdDSlice = findChildByName(afterCmdD, cmdDFrameId, 'CardSlice')
    expect(cmdDIcon && cmdDBadge && cmdDSlice).toBeTruthy()
    if (cmdDIcon && cmdDBadge && cmdDSlice) {
      expect(readSliceIncludedLayerIds(afterCmdD, cmdDSlice)).toEqual([
        cmdDIcon.id,
        cmdDBadge.id,
        external.id,
      ])
    }
    validateDocument(afterCmdD)

    // 5) Direct duplicateGraph with imported Sketch `sketchObjectId` alias in `sketchExportIncludedLayerIds`
    const aliasFixture = makeSliceFixture()
    const sketchObjId = 'ABCD-1234-SKETCH-ICON-UUID'
    setSketchNodeBinding(aliasFixture.doc, aliasFixture.icon, 'sketchObjectId', sketchObjId)
    setSliceLayerMode(aliasFixture.doc, aliasFixture.slice, 2, [sketchObjId, aliasFixture.external.id])
    const dup = duplicateGraph(aliasFixture.doc, {
      document: aliasFixture.doc,
      nodes: collectSubtree(aliasFixture.doc, [aliasFixture.frame.id]),
      roots: [aliasFixture.frame.id],
    })
    const clonedIconId = dup.ids.get(aliasFixture.icon.id)
    const clonedSliceId = dup.ids.get(aliasFixture.slice.id)
    expect(clonedIconId).toBeDefined()
    expect(clonedSliceId).toBeDefined()
    if (clonedIconId && clonedSliceId) {
      expect(readSliceIncludedLayerIds(aliasFixture.doc, aliasFixture.doc.nodes[clonedSliceId])).toEqual([
        clonedIconId,
        aliasFixture.external.id,
      ])
    }
    validateDocument(aliasFixture.doc)
  })
})

describe('Issue #7397 — Sketch Scrubby Zoom Alt-pause and vertical drag classification', () => {
  test('pressing Alt mid-scrub freezes preview at 2x and releasing does not jump to 4x', () => {
    const startView = { x: 0, y: 0, zoom: 1 }
    const d = makeZoomDrag({ x: 200, y: 150 }, startView)
    const scheduled: Array<{ x: number; y: number; zoom: number }> = []
    const setRubber = () => {}

    // Scrub right 120px -> preview reaches 2x.
    updateCanvasZoomDrag({
      d,
      uiMode: 'sketch',
      altKey: false,
      worldPoint: { x: 320, y: 150 },
      pointerScreen: { x: 320, y: 150 },
      scheduleView: view => scheduled.push(view),
      setRubber,
    })
    expect(d.scrubbyZoomActive).toBe(true)
    expect(scheduled).toHaveLength(1)
    expect(scheduled[0].zoom).toBeCloseTo(2, 5)
    expect(d.scrubbyZoomView?.zoom).toBeCloseTo(2, 5)

    // Hold Alt and drag another 120px right -> preview stays frozen at 2x.
    updateCanvasZoomDrag({
      d,
      uiMode: 'sketch',
      altKey: true,
      worldPoint: { x: 440, y: 150 },
      pointerScreen: { x: 440, y: 150 },
      scheduleView: view => scheduled.push(view),
      setRubber,
    })
    expect(scheduled).toHaveLength(1)
    expect(d.scrubbyZoomView?.zoom).toBeCloseTo(2, 5)

    // Release while holding Alt -> commits frozen 2x (NOT 4x!).
    const releaseWithAlt = resolveCanvasZoomRelease({
      d,
      uiMode: 'sketch',
      altKey: true,
      releaseScreen: { x: 440, y: 150 },
      viewport: { width: 1200, height: 800 },
    })
    expect(releaseWithAlt.scrubby).toBe(true)
    expect(releaseWithAlt.nextView.zoom).toBeCloseTo(2, 5)
    expect(releaseWithAlt.nextView).toEqual(d.scrubbyZoomView)

    // Also verify: if user releases Alt just before pointerup (no intervening move),
    // release STILL commits the frozen 2x preview without jumping.
    const d2 = makeZoomDrag({ x: 200, y: 150 }, startView)
    updateCanvasZoomDrag({
      d: d2,
      uiMode: 'sketch',
      altKey: false,
      worldPoint: { x: 320, y: 150 },
      pointerScreen: { x: 320, y: 150 },
      scheduleView: () => {},
      setRubber,
    })
    updateCanvasZoomDrag({
      d: d2,
      uiMode: 'sketch',
      altKey: true,
      worldPoint: { x: 440, y: 150 },
      pointerScreen: { x: 440, y: 150 },
      scheduleView: () => {},
      setRubber,
    })
    const releaseAfterAltUp = resolveCanvasZoomRelease({
      d: d2,
      uiMode: 'sketch',
      altKey: false,
      releaseScreen: { x: 440, y: 150 },
      viewport: { width: 1200, height: 800 },
    })
    expect(releaseAfterAltUp.scrubby).toBe(true)
    expect(releaseAfterAltUp.nextView.zoom).toBeCloseTo(2, 5)

    // Resuming pointer movement with Alt released unpauses live scrub cleanly.
    const d3 = makeZoomDrag({ x: 200, y: 150 }, startView)
    updateCanvasZoomDrag({
      d: d3,
      uiMode: 'sketch',
      altKey: false,
      worldPoint: { x: 320, y: 150 },
      pointerScreen: { x: 320, y: 150 },
      scheduleView: () => {},
      setRubber,
    })
    updateCanvasZoomDrag({
      d: d3,
      uiMode: 'sketch',
      altKey: true,
      worldPoint: { x: 440, y: 150 },
      pointerScreen: { x: 440, y: 150 },
      scheduleView: () => {},
      setRubber,
    })
    updateCanvasZoomDrag({
      d: d3,
      uiMode: 'sketch',
      altKey: false,
      worldPoint: { x: 440, y: 150 },
      pointerScreen: { x: 440, y: 150 },
      scheduleView: () => {},
      setRubber,
    })
    const releaseResumed = resolveCanvasZoomRelease({
      d: d3,
      uiMode: 'sketch',
      altKey: false,
      releaseScreen: { x: 440, y: 150 },
      viewport: { width: 1200, height: 800 },
    })
    expect(releaseResumed.scrubby).toBe(true)
    expect(releaseResumed.nextView.zoom).toBeCloseTo(4, 5)
  })

  test('pure vertical 200px drag activates scrubby mode and is never misclassified as click-to-zoom', () => {
    // 2D distance threshold checks.
    expect(hasScrubbyZoomActivated({ x: 100, y: 100 }, { x: 102, y: 102 }, false)).toBe(false)
    expect(hasScrubbyZoomActivated({ x: 100, y: 100 }, { x: 100, y: 104 }, false)).toBe(true)
    expect(hasScrubbyZoomActivated({ x: 200, y: 150 }, { x: 200, y: 350 }, false)).toBe(true)

    const startView = { x: 0, y: 0, zoom: 1 }
    const d = makeZoomDrag({ x: 200, y: 150 }, startView)
    const scheduled: Array<{ x: number; y: number; zoom: number }> = []

    updateCanvasZoomDrag({
      d,
      uiMode: 'sketch',
      altKey: false,
      worldPoint: { x: 200, y: 350 },
      pointerScreen: { x: 200, y: 350 },
      scheduleView: view => scheduled.push(view),
      setRubber: () => {},
    })
    expect(d.scrubbyZoomActive).toBe(true)
    expect(scheduled).toHaveLength(1)
    expect(scheduled[0].zoom).toBeCloseTo(1, 5)

    const release = resolveCanvasZoomRelease({
      d,
      uiMode: 'sketch',
      altKey: false,
      releaseScreen: { x: 200, y: 350 },
      viewport: { width: 1200, height: 800 },
    })
    expect(release.scrubby).toBe(true)
    expect(release.nextView.zoom).toBeCloseTo(1, 5)

    // Dragging vertically out 200px and returning to origin still does not click-zoom.
    const dBack = makeZoomDrag({ x: 200, y: 150 }, startView)
    updateCanvasZoomDrag({
      d: dBack,
      uiMode: 'sketch',
      altKey: false,
      worldPoint: { x: 200, y: 350 },
      pointerScreen: { x: 200, y: 350 },
      scheduleView: () => {},
      setRubber: () => {},
    })
    const releaseBack = resolveCanvasZoomRelease({
      d: dBack,
      uiMode: 'sketch',
      altKey: false,
      releaseScreen: { x: 200, y: 150 },
      viewport: { width: 1200, height: 800 },
    })
    expect(releaseBack.scrubby).toBe(true)
    expect(releaseBack.nextView.zoom).toBeCloseTo(1, 5)

    // Pure vertical drag with no intermediate pointermove still avoids click-zoom.
    const dFast = makeZoomDrag({ x: 200, y: 150 }, startView)
    const releaseFast = resolveCanvasZoomRelease({
      d: dFast,
      uiMode: 'sketch',
      altKey: false,
      releaseScreen: { x: 200, y: 350 },
      viewport: { width: 1200, height: 800 },
    })
    expect(releaseFast.scrubby).toBe(true)
    expect(releaseFast.nextView.zoom).toBeCloseTo(1, 5)

    // Plain click (< 4px) and Alt+click (< 4px) preserve step zoom in / out.
    const clickDrag = makeZoomDrag({ x: 200, y: 150 }, startView)
    const clickRelease = resolveCanvasZoomRelease({
      d: clickDrag,
      uiMode: 'sketch',
      altKey: false,
      releaseScreen: { x: 201, y: 152 },
      viewport: { width: 1200, height: 800 },
    })
    expect(clickRelease.scrubby).toBe(false)
    expect(clickRelease.nextView.zoom).toBeCloseTo(2, 5)

    const altClickDrag = makeZoomDrag({ x: 200, y: 150 }, { x: 0, y: 0, zoom: 2 })
    const altClickRelease = resolveCanvasZoomRelease({
      d: altClickDrag,
      uiMode: 'sketch',
      altKey: true,
      releaseScreen: { x: 200, y: 150 },
      viewport: { width: 1200, height: 800 },
    })
    expect(altClickRelease.scrubby).toBe(false)
    expect(altClickRelease.nextView.zoom).toBeCloseTo(1, 5)
  })
})

describe('Issue #7396 — restoreCanvasDropSizing relative sizing inside ordinary Sketch groups', () => {
  test('preserves and recalculates relative width/height inside non-boolean non-graphic groups while clearing grid placement', () => {
    const doc = blank('GroupRelativeDrop')
    doc.schemaVersion = 42

    const regularGroup = node('group', 0, 0, 400, 200)
    const childW = node('rectangle', 20, 20, 100, 50)
    const childBoth = node('rectangle', 140, 20, 200, 50)
    regularGroup.children = [childW.id, childBoth.id]

    const regularFrame = node('frame', 500, 0, 400, 200)
    const frameChild = node('rectangle', 20, 20, 100, 50)
    regularFrame.children = [frameChild.id]

    doc.nodes = {
      [regularGroup.id]: regularGroup,
      [childW.id]: childW,
      [childBoth.id]: childBoth,
      [regularFrame.id]: regularFrame,
      [frameChild.id]: frameChild,
    }
    doc.pages[0].children = [regularGroup.id, regularFrame.id]

    const savedFromGrid = {
      ...defaultSizing(),
      width: 'relative' as const,
      widthRatio: 0.5,
      height: 'fill' as const,
      columnStart: 2,
      columnSpan: 2,
      rowStart: 1,
      rowSpan: 2,
    }
    const savedBoth = {
      ...defaultSizing(),
      width: 'relative' as const,
      widthRatio: 0.8,
      height: 'relative' as const,
      heightRatio: 0.8,
    }
    restoreCanvasDropSizing(
      doc,
      new Map<string, Sizing>([
        [childW.id, savedFromGrid],
        [childBoth.id, savedBoth],
        [frameChild.id, structuredClone(savedFromGrid)],
      ]),
      [childW.id, childBoth.id, frameChild.id],
      false,
    )

    expect(doc.nodes[childW.id].sizing).toMatchObject({
      width: 'relative',
      height: 'fixed',
      absolute: false,
      columnSpan: 1,
      rowSpan: 1,
    })
    expect(doc.nodes[childW.id].sizing?.widthRatio).toBeCloseTo(0.25, 10)
    expect(doc.nodes[childW.id].sizing?.heightRatio).toBeUndefined()
    expect(doc.nodes[childW.id].sizing?.columnStart).toBeUndefined()
    expect(doc.nodes[childW.id].sizing?.rowStart).toBeUndefined()

    expect(doc.nodes[childBoth.id].sizing?.width).toBe('relative')
    expect(doc.nodes[childBoth.id].sizing?.widthRatio).toBeCloseTo(0.5, 10)
    expect(doc.nodes[childBoth.id].sizing?.height).toBe('relative')
    expect(doc.nodes[childBoth.id].sizing?.heightRatio).toBeCloseTo(0.25, 10)

    // Frame container behavior stays consistent with regular group.
    expect(doc.nodes[frameChild.id].sizing?.width).toBe('relative')
    expect(doc.nodes[frameChild.id].sizing?.widthRatio).toBeCloseTo(0.25, 10)

    validateDocument(doc)
  })

  test('clears relative sizing to fixed for boolean groups, graphic containers, sections, and top-level page drops', () => {
    const doc = blank('NegativeGroupRelativeDrop')
    doc.schemaVersion = 42

    const boolGroup = node('group', 0, 0, 300, 200)
    boolGroup.booleanOperation = 'union'
    const boolChild = node('rectangle', 0, 0, 150, 80)
    boolGroup.children = [boolChild.id]

    const graphicFrame = node('frame', 400, 0, 300, 200)
    graphicFrame.graphic = true
    const graphicFrameChild = node('rectangle', 0, 0, 150, 80)
    graphicFrame.children = [graphicFrameChild.id]

    const section = node('section', 0, 300, 400, 200)
    const sectionChild = node('rectangle', 0, 0, 150, 80)
    section.children = [sectionChild.id]

    const pageChild = node('rectangle', 500, 300, 150, 80)

    doc.nodes = {
      [boolGroup.id]: boolGroup,
      [boolChild.id]: boolChild,
      [graphicFrame.id]: graphicFrame,
      [graphicFrameChild.id]: graphicFrameChild,
      [section.id]: section,
      [sectionChild.id]: sectionChild,
      [pageChild.id]: pageChild,
    }
    doc.pages[0].children = [boolGroup.id, graphicFrame.id, section.id, pageChild.id]

    const savedRel = {
      ...defaultSizing(),
      width: 'relative' as const,
      widthRatio: 0.5,
      height: 'relative' as const,
      heightRatio: 0.4,
    }
    const targetIds = [boolChild.id, graphicFrameChild.id, sectionChild.id, pageChild.id]
    restoreCanvasDropSizing(
      doc,
      new Map(targetIds.map(id => [id, structuredClone(savedRel)])),
      targetIds,
      false,
    )

    for (const id of targetIds) {
      expect(doc.nodes[id].sizing?.width).toBe('fixed')
      expect(doc.nodes[id].sizing?.height).toBe('fixed')
      expect(doc.nodes[id].sizing?.widthRatio).toBeUndefined()
      expect(doc.nodes[id].sizing?.heightRatio).toBeUndefined()
    }
    validateDocument(doc)

    // Defensive negative control: a group erroneously marked `graphic: true` also clears relative to fixed.
    const graphicGroupDoc = blank('GraphicGroupDefensive')
    graphicGroupDoc.schemaVersion = 42
    const graphicGroup = node('group', 0, 0, 300, 200)
    graphicGroup.graphic = true
    const graphicGroupChild = node('rectangle', 0, 0, 150, 80)
    graphicGroup.children = [graphicGroupChild.id]
    graphicGroupDoc.nodes = { [graphicGroup.id]: graphicGroup, [graphicGroupChild.id]: graphicGroupChild }
    graphicGroupDoc.pages[0].children = [graphicGroup.id]
    restoreCanvasDropSizing(
      graphicGroupDoc,
      new Map([[graphicGroupChild.id, structuredClone(savedRel)]]),
      [graphicGroupChild.id],
      false,
    )
    expect(graphicGroupDoc.nodes[graphicGroupChild.id].sizing?.width).toBe('fixed')
    expect(graphicGroupDoc.nodes[graphicGroupChild.id].sizing?.widthRatio).toBeUndefined()
  })
})

describe('Issue #7396 — resolveFrameResizePatches multi-selected Sketch frames with resizesContent=false', () => {
  test('rebases children across all multi-selected resizesContent=false Sketch frames without shifting children out of translated frames', () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('MultiSketchFrameResize')
    doc.schemaVersion = 42

    const frameA = node('frame', 0, 0, 100, 100)
    frameA.name = 'FrameA'
    const childAStretch = node('rectangle', 10, 10, 40, 40)
    childAStretch.constraints = { horizontal: 'stretch', vertical: 'stretch' }
    const childAEnd = node('rectangle', 60, 60, 20, 20)
    childAEnd.constraints = { horizontal: 'end', vertical: 'end' }
    frameA.children = [childAStretch.id, childAEnd.id]

    const frameB = node('frame', 200, 0, 100, 100)
    frameB.name = 'FrameB'
    const childBScale = node('rectangle', 10, 10, 40, 40)
    childBScale.constraints = { horizontal: 'scale', vertical: 'scale' }
    const childBRel = node('rectangle', 10, 60, 50, 20)
    childBRel.sizing = { ...defaultSizing(), width: 'relative', widthRatio: 0.5 }
    const childBGroup = node('group', 60, 10, 30, 30)
    const childBScoped = node('rectangle', 0, 0, 30, 30)
    childBScoped.constraints = { horizontal: 'end', vertical: 'stretch', frameScoped: true }
    childBGroup.children = [childBScoped.id]
    frameB.children = [childBScale.id, childBRel.id, childBGroup.id]

    doc.nodes = {
      [frameA.id]: frameA,
      [childAStretch.id]: childAStretch,
      [childAEnd.id]: childAEnd,
      [frameB.id]: frameB,
      [childBScale.id]: childBScale,
      [childBRel.id]: childBRel,
      [childBGroup.id]: childBGroup,
      [childBScoped.id]: childBScoped,
    }
    doc.pages[0].children = [frameA.id, frameB.id]
    setSketchFrameAdjustsContent(doc, frameA, false)
    setSketchFrameAdjustsContent(doc, frameB, false)
    expect(sketchFrameAdjustsContent(doc, frameA)).toBe(false)
    expect(sketchFrameAdjustsContent(doc, frameB)).toBe(false)
    validateDocument(doc)

    // Simulate multi-selection 2x horizontal, 1.5x vertical resize where frameB also shifts x: 200 -> 400.
    const basePatches: Record<string, Partial<DesignNode>> = {
      [frameA.id]: { transform: [1, 0, 0, 1, 0, 0], width: 200, height: 150 },
      [frameB.id]: { transform: [1, 0, 0, 1, 400, 0], width: 200, height: 150 },
    }
    const patches = resolveFrameResizePatches(
      doc,
      { kind: 'resize', ids: [frameA.id, frameB.id] },
      basePatches,
      'sketch',
      { metaKey: false, ctrlKey: false },
      'mac',
    )

    // Both frames keep their multi-selection transform & resized dimensions.
    expect(patches[frameA.id]).toMatchObject({ transform: [1, 0, 0, 1, 0, 0], width: 200, height: 150 })
    expect(patches[frameB.id]).toMatchObject({ transform: [1, 0, 0, 1, 400, 0], width: 200, height: 150 })

    // Every constrained/relative/frameScoped child in BOTH frames gets rebased, and frameB's children stay anchored to frameB!
    expect(patches[childAStretch.id]?.constraints).toMatchObject({ referenceWidth: 200, referenceHeight: 150 })
    expect(patches[childAEnd.id]?.constraints).toMatchObject({ referenceWidth: 200, referenceHeight: 150 })
    expect(patches[childBScale.id]?.constraints).toMatchObject({ referenceWidth: 200, referenceHeight: 150 })
    expect(patches[childBScale.id]?.transform).toBeUndefined()
    expect(patches[childBRel.id]?.sizing?.width).toBe('relative')
    expect(patches[childBRel.id]?.sizing?.widthRatio).toBeCloseTo(0.25, 10)
    expect(patches[childBScoped.id]?.constraints).toMatchObject({ referenceWidth: 200, referenceHeight: 150 })

    // Commit through real Rust WASM Editor layout engine and verify zero child stretching or drift!
    const editor = new Editor(doc)
    editors.push(editor)
    editor.begin('Multi-frame resize')
    editor.preview(patches)
    editor.commit()

    const after = editor.state.doc
    expect(after.nodes[frameA.id].width).toBeCloseTo(200, 4)
    expect(after.nodes[frameB.id].width).toBeCloseTo(200, 4)
    expect(after.nodes[frameB.id].transform[4]).toBeCloseTo(400, 4)

    expect(after.nodes[childAStretch.id].width).toBeCloseTo(40, 4)
    expect(after.nodes[childAStretch.id].height).toBeCloseTo(40, 4)
    expect(after.nodes[childAStretch.id].transform[4]).toBeCloseTo(10, 4)
    expect(after.nodes[childAEnd.id].transform[4]).toBeCloseTo(60, 4)
    expect(after.nodes[childAEnd.id].transform[5]).toBeCloseTo(60, 4)

    expect(after.nodes[childBScale.id].width).toBeCloseTo(40, 4)
    expect(after.nodes[childBScale.id].height).toBeCloseTo(40, 4)
    expect(after.nodes[childBScale.id].transform[4]).toBeCloseTo(10, 4)
    expect(after.nodes[childBScale.id].transform[5]).toBeCloseTo(10, 4)
    expect(after.nodes[childBRel.id].width).toBeCloseTo(50, 4)
    expect(after.nodes[childBRel.id].sizing?.width).toBe('relative')
    expect(after.nodes[childBRel.id].sizing?.widthRatio).toBeCloseTo(0.25, 4)
    expect(after.nodes[childBScoped.id].height).toBeCloseTo(30, 4)
    validateDocument(after)
  })

  test('mixed multi-selection respects per-frame resizesContent flag, preserves single-frame NW crop, and leaves Figma mode untouched', () => {
    const doc = blank('MixedSketchFrames')
    doc.schemaVersion = 42

    const frameOff = node('frame', 0, 0, 100, 100)
    const childOff = node('rectangle', 10, 10, 40, 40)
    childOff.constraints = { horizontal: 'stretch', vertical: 'stretch' }
    frameOff.children = [childOff.id]

    const frameOn = node('frame', 200, 0, 100, 100)
    const childOn = node('rectangle', 10, 10, 40, 40)
    childOn.constraints = { horizontal: 'stretch', vertical: 'stretch' }
    frameOn.children = [childOn.id]

    doc.nodes = {
      [frameOff.id]: frameOff,
      [childOff.id]: childOff,
      [frameOn.id]: frameOn,
      [childOn.id]: childOn,
    }
    doc.pages[0].children = [frameOff.id, frameOn.id]
    setSketchFrameAdjustsContent(doc, frameOff, false)
    setSketchFrameAdjustsContent(doc, frameOn, true)
    validateDocument(doc)

    const basePatches: Record<string, Partial<DesignNode>> = {
      [frameOff.id]: { transform: [1, 0, 0, 1, 0, 0], width: 200, height: 100 },
      [frameOn.id]: { transform: [1, 0, 0, 1, 400, 0], width: 200, height: 100 },
    }

    // Sketch mixed selection: frameOff rebases childOff; frameOn lets childOn stretch.
    const sketchPatches = resolveFrameResizePatches(
      doc,
      { kind: 'resize', ids: [frameOff.id, frameOn.id] },
      basePatches,
      'sketch',
      { metaKey: false, ctrlKey: false },
      'mac',
    )
    expect(sketchPatches[childOff.id]?.constraints?.referenceWidth).toBe(200)
    expect(sketchPatches[childOn.id]).toBeUndefined()

    const editor = new Editor(doc)
    editors.push(editor)
    editor.begin('Mixed resize')
    editor.preview(sketchPatches)
    editor.commit()
    expect(editor.state.doc.nodes[childOff.id].width).toBeCloseTo(40, 4)
    expect(editor.state.doc.nodes[childOn.id].width).toBeCloseTo(140, 4)

    // Figma mode does not apply Sketch resizesContent suppression.
    const figmaPatches = resolveFrameResizePatches(
      doc,
      { kind: 'resize', ids: [frameOff.id, frameOn.id] },
      basePatches,
      'figma',
      { metaKey: false, ctrlKey: false },
      'mac',
    )
    expect(figmaPatches).toBe(basePatches)

    // Single-frame NW resize shifts childOff local transform so world position stays fixed.
    const singleNwPatches = resolveFrameResizePatches(
      doc,
      { kind: 'resize', ids: [frameOff.id] },
      { [frameOff.id]: { transform: [1, 0, 0, 1, -40, -20], width: 140, height: 120 } },
      'sketch',
      { metaKey: false, ctrlKey: false },
      'mac',
    )
    expect(singleNwPatches[childOff.id]?.transform?.[4]).toBeCloseTo(50, 5)
    expect(singleNwPatches[childOff.id]?.transform?.[5]).toBeCloseTo(30, 5)
    expect(singleNwPatches[childOff.id]?.constraints).toMatchObject({ referenceWidth: 140, referenceHeight: 120 })
  })
})
