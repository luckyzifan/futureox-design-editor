// Regression tests for #7480 (Smart Selection ragged grids, non-negative tidy,
// Sketch uneven reorder gap preservation, 2D grid reorder alignment preservation)
// and #7476 (cross-document repeated paste local master reuse + negative controls)
// running against real Rust WASM Editor + mounted CanvasSmartSelection.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { tidyOffsets } from './align-engine'
import { CanvasSmartSelection } from './CanvasSmartSelection'
import { installCanvasGestureDom } from './canvas-gesture-test-dom'
import { insertInstance, stampKeys } from './components'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { prepareDocumentForEditing } from './kernel/picking'
import { blank, defaultLayout, node, paint, validateDocument, type Bounds, type DesignDocument, type DesignNode } from './model'
import { applyPasteOverPlan, planPasteOverSelection } from './paste-over-selection'
import { smartReorder, smartSelection, smartSpacing } from './smart-selection'

const editors: Editor[] = []
let activeDom: ReturnType<typeof installCanvasGestureDom>['dom'] | null = null
let activeRoot: Root | null = null
let activeMount: HTMLDivElement | null = null

function trackEditor(doc: DesignDocument): Editor {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

async function mountSmartSelection(
  editor: Editor,
  view = { x: 0, y: 0, zoom: 1 },
  size = { width: 1000, height: 800 },
) {
  if (!activeDom) {
    activeDom = installCanvasGestureDom().dom
    activeMount = document.createElement('div')
    document.body.appendChild(activeMount)
    activeRoot = createRoot(activeMount)
  }
  const root = activeRoot
  if (!root) throw new Error('Expected active React root')
  await act(async () => {
    root.render(<CanvasSmartSelection editor={editor} view={view} size={size} visible />)
  })
  return activeMount
}

async function hoverPoint(x: number, y: number) {
  if (!activeDom) throw new Error('Expected active DOM')
  await act(async () => {
    window.dispatchEvent(new activeDom.window.MouseEvent('pointermove', { clientX: x, clientY: y, bubbles: true }))
  })
}

afterEach(async () => {
  if (activeRoot) {
    await act(async () => {
      activeRoot?.unmount()
    })
    activeRoot = null
  }
  if (activeMount) {
    activeMount.remove()
    activeMount = null
  }
  if (activeDom) {
    activeDom.window.close()
    activeDom = null
  }
  while (editors.length) editors.pop()?.dispose()
  interfacePreference.reset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function attach(doc: DesignDocument, nodes: DesignNode[], pageIndex = 0): string[] {
  const page = doc.pages[pageIndex]
  for (const item of nodes) {
    doc.nodes[item.id] = item
    page.children.push(item.id)
  }
  return nodes.map(item => item.id)
}

function makeQaSourceDoc(name = 'Doc A', masterName = 'QA Master') {
  const doc = blank(name)
  const sourcePage = doc.pages[0]
  sourcePage.name = 'Source'
  const mastersPage = {
    id: `${doc.id}-masters`,
    name: 'Masters',
    children: [] as string[],
    background: '#f5f5f5',
  }
  doc.pages.push(mastersPage)

  const master = node('frame', 40, 40, 120, 48)
  master.name = masterName
  master.component = { variants: {}, properties: {} }
  const masterBg = node('rectangle', 0, 0, 120, 48)
  masterBg.name = 'Master BG'
  masterBg.fills = [paint('#3b82f6')]
  master.children = [masterBg.id]
  doc.nodes[master.id] = master
  doc.nodes[masterBg.id] = masterBg
  mastersPage.children.push(master.id)
  stampKeys(doc, master.id)

  const instanceId = insertInstance(doc, master.id, sourcePage.id, { x: 40, y: 200 })
  doc.nodes[instanceId].name = 'QA Instance'

  const bundle = node('frame', 200, 200, 220, 100)
  bundle.name = 'QA Bundle'
  bundle.layout = { ...defaultLayout(), mode: 'horizontal', gap: 12 }
  const rail = node('frame', 0, 0, 80, 80)
  rail.name = 'QA Rail'
  rail.layout = { ...defaultLayout(), mode: 'vertical', gap: 8 }
  const badge = node('rectangle', 0, 0, 40, 40)
  badge.name = 'QA Badge'
  badge.fills = [paint('#f97316')]
  bundle.children = [rail.id, badge.id]
  doc.nodes[bundle.id] = bundle
  doc.nodes[rail.id] = rail
  doc.nodes[badge.id] = badge
  sourcePage.children.push(bundle.id)

  return { doc, sourcePageId: sourcePage.id, mastersPageId: mastersPage.id, masterId: master.id, instanceId, bundleId: bundle.id }
}

function componentMasters(doc: DesignDocument, name?: string): DesignNode[] {
  return Object.values(doc.nodes).filter(item => Boolean(item.component) && (name === undefined || item.name === name))
}

function componentInstances(doc: DesignDocument): DesignNode[] {
  return Object.values(doc.nodes).filter(item => Boolean(item.instance))
}

describe('#7480 Smart Selection ragged grids, non-negative tidy, and reorder fidelity', () => {
  test('1a. recognizes ragged last-row grids (3+2, 4+3, 2+1) with spacing/reorder and hides Tidy Up', async () => {
    interfacePreference.set({ uiMode: 'figma' })
    const doc = blank('Ragged 3+2')
    const cards = [
      node('rectangle', 80, 80, 100, 60),
      node('rectangle', 200, 80, 100, 60),
      node('rectangle', 320, 80, 100, 60),
      node('rectangle', 80, 160, 100, 60),
      node('rectangle', 200, 160, 100, 60),
    ]
    const ids = attach(doc, cards)
    const editor = trackEditor(doc)
    editor.select(ids)

    const model = smartSelection(editor.state.doc, editor.state.page, ids)
    expect(model).not.toBeNull()
    if (!model) throw new Error('Expected ragged 3+2 Smart Selection')
    expect(model.x).toHaveLength(3)
    expect(model.y).toHaveLength(2)
    expect(model.gapX).toBe(20)
    expect(model.gapY).toBe(20)

    // Mounted CanvasSmartSelection must hide Tidy Up and show all 5 reorder dots + 2 x-handles + 1 y-handle.
    const mount = await mountSmartSelection(editor)
    expect(mount?.querySelector('[data-testid="canvas-tidy-up"]')).toBeNull()
    await hoverPoint(150, 120)
    expect(mount?.querySelectorAll('[data-testid="smart-reorder"]')).toHaveLength(5)
    expect(mount?.querySelectorAll('[data-testid="smart-gap-x"]')).toHaveLength(2)
    expect(mount?.querySelectorAll('[data-testid="smart-gap-y"]')).toHaveLength(1)

    // smartSpacing on X and Y moves all 5 cards cleanly and stays recognized.
    const spacedX = smartSpacing(editor.state.doc, model, 'x', 30)
    await act(async () => {
      editor.change('space-x', draft => {
        for (const [id, patch] of Object.entries(spacedX)) Object.assign(draft.nodes[id], patch)
      })
    })
    expect(ids.map(id => editor.state.doc.nodes[id].transform[4])).toEqual([80, 210, 340, 80, 210])
    const afterX = smartSelection(editor.state.doc, editor.state.page, ids)
    expect(afterX?.gapX).toBe(30)
    expect(afterX?.gapY).toBe(20)

    const spacedY = smartSpacing(editor.state.doc, afterX as NonNullable<typeof afterX>, 'y', 40)
    await act(async () => {
      editor.change('space-y', draft => {
        for (const [id, patch] of Object.entries(spacedY)) Object.assign(draft.nodes[id], patch)
      })
    })
    expect(ids.map(id => editor.state.doc.nodes[id].transform[5])).toEqual([80, 80, 80, 180, 180])

    // smartReorder swaps card 0 and card 4 across rows while preserving 3+2 layout.
    const afterY = smartSelection(editor.state.doc, editor.state.page, ids)
    expect(afterY).not.toBeNull()
    const reordered = smartReorder(editor.state.doc, afterY as NonNullable<typeof afterY>, [ids[0]], ids[4], true)
    expect(reordered[ids[4]].transform.slice(4)).toEqual([80, 80])
    expect(reordered[ids[0]].transform.slice(4)).toEqual([210, 180])

    // Uneven ragged 3+2 grid shows Tidy Up before click, then hides Tidy Up after click.
    const messyDoc = blank('Messy Ragged 3+2')
    const messyIds = attach(messyDoc, [
      node('rectangle', 80, 80, 100, 60),
      node('rectangle', 210, 84, 100, 60),
      node('rectangle', 320, 78, 100, 60),
      node('rectangle', 86, 162, 100, 60),
      node('rectangle', 194, 158, 100, 60),
    ])
    const messyEditor = trackEditor(messyDoc)
    messyEditor.select(messyIds)
    const messyMount = await mountSmartSelection(messyEditor)
    const messyTidy = messyMount?.querySelector('[data-testid="canvas-tidy-up"]') as HTMLButtonElement | null
    expect(messyTidy).not.toBeNull()
    await act(async () => {
      messyTidy?.click()
    })
    expect(smartSelection(messyEditor.state.doc, messyEditor.state.page, messyIds)).not.toBeNull()
    expect(messyMount?.querySelector('[data-testid="canvas-tidy-up"]')).toBeNull()
    await hoverPoint(150, 120)
    expect(messyMount?.querySelectorAll('[data-testid="smart-reorder"]')).toHaveLength(5)
    expect(messyMount?.querySelectorAll('[data-testid="smart-gap-x"]')).toHaveLength(2)
    expect(messyMount?.querySelectorAll('[data-testid="smart-gap-y"]')).toHaveLength(1)

    // 4+3 and 2+1 ragged grids are also recognized.
    const doc43 = blank('Ragged 4+3')
    const ids43 = attach(doc43, [
      ...[0, 120, 240, 360].map(x => node('rectangle', x, 0, 100, 60)),
      ...[0, 120, 240].map(x => node('rectangle', x, 80, 100, 60)),
    ])
    const model43 = smartSelection(doc43, doc43.pages[0].id, ids43)
    expect(model43?.x).toHaveLength(4)
    expect(model43?.y).toHaveLength(2)

    const doc21 = blank('Ragged 2+1')
    const ids21 = attach(doc21, [
      node('rectangle', 0, 0, 100, 60),
      node('rectangle', 120, 0, 100, 60),
      node('rectangle', 0, 80, 100, 60),
    ])
    const model21 = smartSelection(doc21, doc21.pages[0].id, ids21)
    expect(model21?.x).toHaveLength(2)
    expect(model21?.y).toHaveLength(2)

    // Negative controls: inverted-L (trailing row missing col 0) and shorter top row stay rejected.
    const docInvL = blank('Inverted L')
    const idsInvL = attach(docInvL, [
      node('rectangle', 0, 0, 100, 60),
      node('rectangle', 120, 0, 100, 60),
      node('rectangle', 120, 80, 100, 60),
    ])
    expect(smartSelection(docInvL, docInvL.pages[0].id, idsInvL)).toBeNull()

    const docShortTop = blank('Short Top')
    const idsShortTop = attach(docShortTop, [
      node('rectangle', 0, 0, 100, 60),
      node('rectangle', 120, 0, 100, 60),
      node('rectangle', 0, 80, 100, 60),
      node('rectangle', 120, 80, 100, 60),
      node('rectangle', 240, 80, 100, 60),
    ])
    expect(smartSelection(docShortTop, docShortTop.pages[0].id, idsShortTop)).toBeNull()
  })

  test('1b & 2. overlapping cards Tidy Up expands with non-negative gap=0 and immediately exits Tidy Up loop', async () => {
    interfacePreference.set({ uiMode: 'figma' })
    const doc = blank('Overlapping Cards')
    const cards = [
      node('rectangle', 80, 320, 100, 60),
      node('rectangle', 155, 320, 100, 60),
      node('rectangle', 220, 320, 100, 60),
    ]
    const ids = attach(doc, cards)
    const editor = trackEditor(doc)
    editor.select(ids)

    const beforeDoc = editor.state.doc
    const mount = await mountSmartSelection(editor)
    const tidyBtn = mount?.querySelector('[data-testid="canvas-tidy-up"]') as HTMLButtonElement | null
    expect(tidyBtn).not.toBeNull()

    await act(async () => {
      tidyBtn?.click()
    })

    // Non-overlapping flush positions: x = 80, 180, 280 (gap = 0, never negative -30).
    const xs = ids.map(id => editor.state.doc.nodes[id].transform[4])
    expect(xs).toEqual([80, 180, 280])
    expect(xs[1] - xs[0] - 100).toBe(0)
    expect(xs[2] - xs[1] - 100).toBe(0)

    // Smart Selection now recognizes the tidied row and Tidy Up disappears immediately.
    const model = smartSelection(editor.state.doc, editor.state.page, ids)
    expect(model).not.toBeNull()
    expect(model?.gapX).toBe(0)
    expect(mount?.querySelector('[data-testid="canvas-tidy-up"]')).toBeNull()

    await hoverPoint(180, 350)
    expect(mount?.querySelectorAll('[data-testid="smart-reorder"]')).toHaveLength(3)
    expect(mount?.querySelectorAll('[data-testid="smart-gap-x"]')).toHaveLength(2)

    // Undo restores the original overlapping layout atomically.
    await act(async () => {
      editor.undo()
    })
    expect(editor.state.doc).toEqual(beforeDoc)

    // Vertical overlapping single column also expands with non-negative gap=0 (last item not pinned back).
    const colRects: Bounds[] = [
      { x: 40, y: 80, width: 100, height: 60 },
      { x: 40, y: 120, width: 100, height: 60 },
      { x: 40, y: 160, width: 100, height: 60 },
    ]
    const colDeltas = tidyOffsets(colRects)
    expect(colDeltas).not.toBeNull()
    const colYs = colRects.map((box, index) => box.y + (colDeltas?.[index].y ?? 0))
    expect(colYs).toEqual([80, 140, 200])

    // Multi-row overlapping grid also expands both axes with non-negative gap=0.
    const gridRects: Bounds[] = [
      { x: 0, y: 0, width: 100, height: 60 },
      { x: 70, y: 0, width: 100, height: 60 },
      { x: 0, y: 40, width: 100, height: 60 },
      { x: 70, y: 40, width: 100, height: 60 },
    ]
    const gridDeltas = tidyOffsets(gridRects)
    expect(gridDeltas).not.toBeNull()
    const movedGrid = gridRects.map((box, index) => ({
      x: box.x + (gridDeltas?.[index].x ?? 0),
      y: box.y + (gridDeltas?.[index].y ?? 0),
    }))
    expect(movedGrid).toEqual([
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 0, y: 60 },
      { x: 100, y: 60 },
    ])
  })

  test('3. Sketch uneven single-axis smartReorder preserves individual slot gaps instead of flattening to average', () => {
    // Horizontal uneven row: x = 0, 60, 160 (width 50 -> gaps [10, 50], mean 30).
    const hDoc = blank('Sketch Uneven Row')
    const hCards = [
      node('rectangle', 0, 20, 50, 40),
      node('rectangle', 60, 20, 50, 40),
      node('rectangle', 160, 20, 50, 40),
    ]
    const hIds = attach(hDoc, hCards)
    const hModel = smartSelection(hDoc, hDoc.pages[0].id, hIds, undefined, true)
    expect(hModel?.gapsX).toEqual([10, 50])

    const hPatches = smartReorder(hDoc, hModel as NonNullable<typeof hModel>, [hIds[0]], hIds[1], true)
    // Order becomes [h1, h0, h2] at x = 0, 60, 160 -> gaps remain [10, 50]!
    expect(hPatches[hIds[1]].transform[4]).toBeCloseTo(0, 5)
    expect(hPatches[hIds[0]].transform[4]).toBeCloseTo(60, 5)
    expect(hPatches[hIds[2]].transform[4]).toBeCloseTo(160, 5)
    expect(hPatches[hIds[0]].transform[4] - (hPatches[hIds[1]].transform[4] + 50)).toBeCloseTo(10, 5)
    expect(hPatches[hIds[2]].transform[4] - (hPatches[hIds[0]].transform[4] + 50)).toBeCloseTo(50, 5)

    // Vertical uneven column: y = 0, 60, 160 (height 50 -> gaps [10, 50]).
    const vDoc = blank('Sketch Uneven Column')
    const vCards = [
      node('rectangle', 20, 0, 40, 50),
      node('rectangle', 20, 60, 40, 50),
      node('rectangle', 20, 160, 40, 50),
    ]
    const vIds = attach(vDoc, vCards)
    const vModel = smartSelection(vDoc, vDoc.pages[0].id, vIds, undefined, true)
    expect(vModel?.gapsY).toEqual([10, 50])
    const vPatches = smartReorder(vDoc, vModel as NonNullable<typeof vModel>, [vIds[0]], vIds[1], false)
    expect(vPatches[vIds[1]].transform[5]).toBeCloseTo(0, 5)
    expect(vPatches[vIds[0]].transform[5]).toBeCloseTo(60, 5)
    expect(vPatches[vIds[2]].transform[5]).toBeCloseTo(160, 5)
  })

  test('4. 2D grid smartReorder preserves cell horizontal/vertical alignment and never shifts untouched rows', () => {
    const doc = blank('2x2 Top Aligned Grid')
    // Row 0 (y=0..100): a is top-aligned shorter cell (h=40 at y=0), b is tall (h=100 at y=0).
    // Row 1 (y=120..220): c is narrow horizontally centered (x=30, w=40) and top-aligned (y=120, h=40), d is 100x100.
    const a = node('rectangle', 0, 0, 100, 40)
    const b = node('rectangle', 120, 0, 100, 100)
    const c = node('rectangle', 30, 120, 40, 40)
    const d = node('rectangle', 120, 120, 100, 100)
    const ids = attach(doc, [a, b, c, d])

    const model = smartSelection(doc, doc.pages[0].id, ids)
    expect(model).not.toBeNull()
    expect([model?.gapX, model?.gapY]).toEqual([20, 20])

    // Swap only row 0 items (a <-> b).
    const patches = smartReorder(doc, model as NonNullable<typeof model>, [a.id], b.id, true)
    // b -> col 0, row 0: (0, 0)
    expect(patches[b.id].transform.slice(4)).toEqual([0, 0])
    // a -> col 1, row 0: preserves top alignment y=0 (never forced to center y=30!)
    expect(patches[a.id].transform[4]).toBeCloseTo(120, 5)
    expect(patches[a.id].transform[5]).toBeCloseTo(0, 5)
    // Untouched row 1 item c stays at exact (30, 120) — never pulled to (0, 150)!
    expect(patches[c.id].transform[4]).toBeCloseTo(30, 5)
    expect(patches[c.id].transform[5]).toBeCloseTo(120, 5)
    // Untouched row 1 item d stays at exact (120, 120).
    expect(patches[d.id].transform[4]).toBeCloseTo(120, 5)
    expect(patches[d.id].transform[5]).toBeCloseTo(120, 5)
  })
})

describe('#7476 cross-document repeated component paste reuses imported local master', () => {
  test.each(['figma', 'sketch'] as const)(
    'repeated Cmd+V in %s mode shares one QA Master with clean undo/redo and save/reopen survival',
    uiMode => {
      interfacePreference.set({ uiMode })
      const source = makeQaSourceDoc('Doc A', 'QA Master')
      const editorA = trackEditor(source.doc)
      editorA.select([source.bundleId, source.instanceId])
      const packet = editorA.exportClipboard()
      expect(packet).toBeTruthy()
      if (!packet) throw new Error('Expected serialized clipboard packet')

      const editorB = trackEditor(blank('Doc B'))
      const initialDocB = editorB.state.doc

      // 1st paste into blank Doc B
      editorB.importClipboard(packet)
      editorB.pasteToSelection()
      const firstMasters = componentMasters(editorB.state.doc, 'QA Master')
      expect(firstMasters).toHaveLength(1)
      const masterId = firstMasters[0].id
      const firstInstances = componentInstances(editorB.state.doc)
      expect(firstInstances).toHaveLength(1)
      expect(firstInstances[0].instance?.componentId).toBe(masterId)

      // 2nd paste using the SAME clipboard into blank area of Doc B
      editorB.select([])
      editorB.importClipboard(packet)
      editorB.pasteToSelection()
      expect(componentMasters(editorB.state.doc, 'QA Master')).toHaveLength(1)
      const secondInstances = componentInstances(editorB.state.doc)
      expect(secondInstances).toHaveLength(2)
      expect(secondInstances.every(inst => inst.instance?.componentId === masterId)).toBe(true)

      // Undo 2nd paste -> still 1 master, 1 instance
      editorB.undo()
      expect(componentMasters(editorB.state.doc, 'QA Master')).toHaveLength(1)
      expect(componentInstances(editorB.state.doc)).toHaveLength(1)
      expect(componentInstances(editorB.state.doc)[0].instance?.componentId).toBe(masterId)

      // Redo 2nd paste -> STILL 1 master, 2 instances sharing the SAME masterId
      editorB.redo()
      expect(componentMasters(editorB.state.doc, 'QA Master')).toHaveLength(1)
      expect(componentInstances(editorB.state.doc)).toHaveLength(2)
      expect(componentInstances(editorB.state.doc).every(inst => inst.instance?.componentId === masterId)).toBe(true)

      // Save -> close -> reopen through real Rust WASM prepareDocumentForEditing
      const savedJson = JSON.stringify(editorB.state.doc)
      const reopenedDoc = prepareDocumentForEditing(JSON.parse(savedJson))
      validateDocument(reopenedDoc)
      const reopenedEditor = trackEditor(reopenedDoc)
      expect(componentMasters(reopenedEditor.state.doc, 'QA Master')).toHaveLength(1)
      expect(componentInstances(reopenedEditor.state.doc)).toHaveLength(2)
      expect(componentInstances(reopenedEditor.state.doc).every(inst => inst.instance?.componentId === masterId)).toBe(true)

      // 3rd paste after reopening STILL reuses the SAME master!
      reopenedEditor.select([])
      reopenedEditor.importClipboard(packet)
      reopenedEditor.pasteToSelection()
      expect(componentMasters(reopenedEditor.state.doc, 'QA Master')).toHaveLength(1)
      expect(componentInstances(reopenedEditor.state.doc)).toHaveLength(3)
      expect(componentInstances(reopenedEditor.state.doc).every(inst => inst.instance?.componentId === masterId)).toBe(true)

      // Undo BOTH pastes on editorB cleanly restores initial blank Doc B
      editorB.undo()
      editorB.undo()
      expect(componentMasters(editorB.state.doc)).toHaveLength(0)
      expect(componentInstances(editorB.state.doc)).toHaveLength(0)
      expect(editorB.state.doc).toEqual(initialDocB)
    },
  )

  test('Shift+Cmd+R (paste-to-replace & paste-over-selection) + drag + zoom + rename + undo/redo + Cmd+V + reopen keeps 1 master', () => {
    interfacePreference.set({ uiMode: 'figma' })
    const source = makeQaSourceDoc('Doc A', 'QA Master')
    const editorA = trackEditor(source.doc)
    editorA.select([source.bundleId, source.instanceId])
    const packet = editorA.exportClipboard()
    if (!packet) throw new Error('Expected clipboard packet')

    // Target Doc B with a target frame containing two rectangles (one for paste-to-replace, one for paste-over-selection)
    const docB = blank('Doc B')
    const targetFrame = node('frame', 60, 60, 500, 400)
    targetFrame.name = 'Target Frame'
    const targetRect1 = node('rectangle', 20, 20, 120, 60)
    targetRect1.name = 'Target Placeholder 1'
    const targetRect2 = node('rectangle', 200, 20, 120, 60)
    targetRect2.name = 'Target Placeholder 2'
    targetFrame.children = [targetRect1.id, targetRect2.id]
    docB.nodes[targetFrame.id] = targetFrame
    docB.nodes[targetRect1.id] = targetRect1
    docB.nodes[targetRect2.id] = targetRect2
    docB.pages[0].children.push(targetFrame.id)

    const editorB = trackEditor(docB)

    // 1. Replace targetRect1 via paste-to-replace (Shift+Cmd+R)
    editorB.select([targetRect1.id])
    editorB.importClipboard(packet)
    editorB.pasteToSelection(true)
    expect(componentMasters(editorB.state.doc, 'QA Master')).toHaveLength(1)
    const masterId = componentMasters(editorB.state.doc, 'QA Master')[0].id

    // Drag pasted bundle, zoom canvas, rename pasted bundle, undo & redo
    const pastedBundle = Object.values(editorB.state.doc.nodes).find(item => item.name === 'QA Bundle')
    expect(pastedBundle).toBeTruthy()
    if (!pastedBundle) throw new Error('Expected pasted QA Bundle')
    editorB.change('拖动', draft => {
      draft.nodes[pastedBundle.id].transform[4] += 45
      draft.nodes[pastedBundle.id].transform[5] += 25
    })
    editorB.setViewFromCommand({ x: -120, y: -80, zoom: 1.5 })
    editorB.change('重命名', draft => {
      draft.nodes[pastedBundle.id].name = 'QA Bundle Renamed'
    })
    editorB.undo()
    editorB.redo()
    expect(editorB.state.doc.nodes[pastedBundle.id].name).toBe('QA Bundle Renamed')

    // 2. Also run planPasteOverSelection on targetRect2 with the SAME clipboard
    const overPlan = planPasteOverSelection(
      editorB.state.doc,
      editorB.state.page,
      [targetRect2.id],
      packet,
      'figma-like',
    )
    const beforeOver = editorB.state.doc
    editorB.change('覆盖粘贴', draft => applyPasteOverPlan(draft, beforeOver, overPlan.document), overPlan.selection)
    expect(componentMasters(editorB.state.doc, 'QA Master')).toHaveLength(1)

    // 3. Normal Cmd+V on blank canvas with the SAME clipboard
    editorB.select([])
    editorB.importClipboard(packet)
    editorB.pasteToSelection()
    expect(componentMasters(editorB.state.doc, 'QA Master')).toHaveLength(1)
    const allInstances = componentInstances(editorB.state.doc)
    expect(allInstances).toHaveLength(3)
    expect(allInstances.every(inst => inst.instance?.componentId === masterId)).toBe(true)

    // 4. Save & reopen preserves the single master and all 3 shared instance references
    const reopened = prepareDocumentForEditing(JSON.parse(JSON.stringify(editorB.state.doc)))
    validateDocument(reopened)
    expect(componentMasters(reopened, 'QA Master')).toHaveLength(1)
    expect(componentInstances(reopened)).toHaveLength(3)
    expect(componentInstances(reopened).every(inst => inst.instance?.componentId === masterId)).toBe(true)
  })

  test('negative controls: independent same-name and colliding-ID source documents stay isolated; variant sets reuse cleanly', () => {
    interfacePreference.set({ uiMode: 'figma' })
    const sourceA = makeQaSourceDoc('Doc A', 'QA Master')
    const sourceC = makeQaSourceDoc('Doc C', 'QA Master')
    // Independent Doc D cloned from Doc A with a new document ID: SAME name AND colliding master ID!
    const docD = structuredClone(sourceA.doc)
    docD.id = blank('Doc D').id
    docD.name = 'Doc D'

    const editorA = trackEditor(sourceA.doc)
    editorA.select([sourceA.instanceId])
    const packetA = editorA.exportClipboard()
    const editorC = trackEditor(sourceC.doc)
    editorC.select([sourceC.instanceId])
    const packetC = editorC.exportClipboard()
    const editorD = trackEditor(docD)
    editorD.select([sourceA.instanceId])
    const packetD = editorD.exportClipboard()
    if (!packetA || !packetC || !packetD) throw new Error('Expected clipboard packets')

    // Target Doc B already has its own NATIVE component named 'QA Master' with the SAME ID as sourceA.masterId!
    const docB = blank('Doc B')
    const nativeMaster = node('frame', 0, 0, 120, 48)
    nativeMaster.id = sourceA.masterId
    nativeMaster.name = 'QA Master'
    nativeMaster.component = { variants: {}, properties: {} }
    docB.nodes[nativeMaster.id] = nativeMaster
    docB.pages[0].children.push(nativeMaster.id)
    const editorB = trackEditor(docB)

    // Paste from Doc A: MUST NOT merge with Doc B's native colliding-ID master -> imports a fresh master for Doc A.
    editorB.select([])
    editorB.importClipboard(packetA)
    editorB.pasteToSelection()
    expect(componentMasters(editorB.state.doc, 'QA Master')).toHaveLength(2)
    const instA1 = componentInstances(editorB.state.doc)[0]
    const importedFromA = instA1.instance?.componentId
    expect(importedFromA).toBeTruthy()
    expect(importedFromA).not.toBe(nativeMaster.id)

    // 2nd paste from Doc A reuses Doc A's imported master (still 2 masters total).
    editorB.select([])
    editorB.importClipboard(packetA)
    editorB.pasteToSelection()
    expect(componentMasters(editorB.state.doc, 'QA Master')).toHaveLength(2)
    expect(componentInstances(editorB.state.doc).every(inst => inst.instance?.componentId === importedFromA)).toBe(true)

    // Paste from independent Doc C (same name 'QA Master'): MUST NOT merge with Doc A or Doc B native -> 3 masters total!
    editorB.select([])
    editorB.importClipboard(packetC)
    editorB.pasteToSelection()
    expect(componentMasters(editorB.state.doc, 'QA Master')).toHaveLength(3)
    const instC1 = componentInstances(editorB.state.doc).at(-1)
    const importedFromC = instC1?.instance?.componentId
    expect(importedFromC).toBeTruthy()
    expect(importedFromC).not.toBe(nativeMaster.id)
    expect(importedFromC).not.toBe(importedFromA)

    // Paste from independent Doc D (same name AND colliding master ID with Doc A): MUST STAY ISOLATED -> 4 masters total!
    editorB.select([])
    editorB.importClipboard(packetD)
    editorB.pasteToSelection()
    expect(componentMasters(editorB.state.doc, 'QA Master')).toHaveLength(4)
    const instD1 = componentInstances(editorB.state.doc).at(-1)
    const importedFromD = instD1?.instance?.componentId
    expect(importedFromD).toBeTruthy()
    expect(importedFromD).not.toBe(nativeMaster.id)
    expect(importedFromD).not.toBe(importedFromA)
    expect(importedFromD).not.toBe(importedFromC)

    // Repeat paste from Doc C reuses Doc C's master (still 4 masters total).
    editorB.select([])
    editorB.importClipboard(packetC)
    editorB.pasteToSelection()
    expect(componentMasters(editorB.state.doc, 'QA Master')).toHaveLength(4)
    expect(componentInstances(editorB.state.doc).at(-1)?.instance?.componentId).toBe(importedFromC)

    // Variant component set pasted twice across documents reuses both variants without duplicating the set.
    const setDoc = blank('Variant Source')
    const setFrame = node('frame', 0, 0, 240, 80)
    setFrame.name = 'Button Set'
    setFrame.componentSet = true
    const v1 = node('frame', 16, 16, 80, 40)
    v1.name = 'State=Default'
    v1.component = { variants: { State: 'Default' }, properties: {} }
    const v2 = node('frame', 116, 16, 80, 40)
    v2.name = 'State=Hover'
    v2.component = { variants: { State: 'Hover' }, properties: {} }
    setFrame.children = [v1.id, v2.id]
    setDoc.nodes[setFrame.id] = setFrame
    setDoc.nodes[v1.id] = v1
    setDoc.nodes[v2.id] = v2
    setDoc.pages[0].children.push(setFrame.id)
    stampKeys(setDoc, v1.id)
    stampKeys(setDoc, v2.id)
    const vInst1 = insertInstance(setDoc, v1.id, setDoc.pages[0].id, { x: 0, y: 120 })
    const vInst2 = insertInstance(setDoc, v2.id, setDoc.pages[0].id, { x: 100, y: 120 })
    const setEditor = trackEditor(setDoc)
    setEditor.select([vInst1])
    const packetV1 = setEditor.exportClipboard()
    setEditor.select([vInst2])
    const packetV2 = setEditor.exportClipboard()
    if (!packetV1 || !packetV2) throw new Error('Expected variant packets')

    const setTarget = trackEditor(blank('Variant Target'))
    setTarget.importClipboard(packetV1)
    setTarget.pasteToSelection()
    setTarget.select([])
    setTarget.importClipboard(packetV2)
    setTarget.pasteToSelection()
    const sets = Object.values(setTarget.state.doc.nodes).filter(item => Boolean(item.componentSet))
    expect(sets).toHaveLength(1)
    expect(componentMasters(setTarget.state.doc)).toHaveLength(2)
    expect(componentInstances(setTarget.state.doc)).toHaveLength(2)
  })
})
