// @vitest-environment jsdom
// Regression coverage for #6628 (layer tree drag/drop, search/type filter,
// Sketch focus mode drag stability, Dev Mode inline rename cancellation),
// #6629 (Paste Here / In Place / Over Selection structural guards, Paste
// Replace / Over real-bounds alignment, prototype startNode paste-over,
// Figma Dev Mode layer tree context menu commands), and #6614 (non-Design tool
// retirement on standard Figma Design entry).
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { CanvasContextMenu } from './CanvasContextMenu'
import { insertInstance, stampKeys } from './components'
import { Editor } from './engine'
import { dispatchEditorCommand } from './editor-commands'
import { resetFigmaDevMode, setFigmaDevMode } from './figma-dev-mode'
import { allParents, bounds, boxPoints, apply, worldMatrix } from './geometry'
import { interfacePreference } from './interface-preference'
import { canReparentRoots, layerDropPlan } from './layer-drop'
import { Layers } from './Layers'
import { blank, node, paint, type DesignDocument, type DesignNode } from './model'
import { planPasteOverSelection, applyPasteOverPlan } from './paste-over-selection'
import { PendingEditContext } from './pending-edit-context'
import { shortcutPreference } from './shortcut-preference'
import { reconcileUiModeTool } from './ui-mode-switch-cleanup'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let mount: HTMLDivElement | undefined
let editor: Editor | undefined
let originalElementFromPoint: typeof document.elementFromPoint | undefined

function rect(top: number, height = 25, width = 220, left = 0): DOMRect {
  return {
    left, top, right: left + width, bottom: top + height, width, height, x: left, y: top,
    toJSON() { return {} },
  } as DOMRect
}

function makePointerEvent(type: string, init: { clientX: number; clientY: number; button?: number; pointerId?: number }) {
  const event = new MouseEvent(type, {
    bubbles: true, cancelable: true, clientX: init.clientX, clientY: init.clientY,
    button: init.button ?? 0, buttons: type === 'pointerup' ? 0 : 1,
  })
  Object.defineProperties(event, {
    pointerId: { value: init.pointerId ?? 1 },
    isPrimary: { value: true },
    pointerType: { value: 'mouse' },
  })
  return event
}

beforeEach(() => {
  interfacePreference.reset()
  shortcutPreference.set('figma-like')
  resetFigmaDevMode()
  document.body.innerHTML = ''
  mount = document.createElement('div')
  document.body.appendChild(mount)
  root = createRoot(mount)
  originalElementFromPoint = document.elementFromPoint
  HTMLElement.prototype.setPointerCapture = () => {}
  HTMLElement.prototype.hasPointerCapture = () => false
  HTMLElement.prototype.releasePointerCapture = () => {}
})

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = undefined
  mount?.remove()
  mount = undefined
  editor?.dispose()
  editor = undefined
  if (originalElementFromPoint) document.elementFromPoint = originalElementFromPoint
  interfacePreference.reset()
  shortcutPreference.set('figma-like')
  resetFigmaDevMode()
  vi.restoreAllMocks()
})

async function renderLayers(ed: Editor) {
  await act(async () => {
    root?.render(
      <PendingEditContext.Provider value={ed}>
        <Layers editor={ed} />
      </PendingEditContext.Provider>,
    )
    for (let i = 0; i < 4; i++) await Promise.resolve()
  })
}

function stubVirtualListGeometry(container: HTMLElement) {
  const list = container.querySelector<HTMLElement>('.layer-list')
  if (list) {
    vi.spyOn(list, 'getBoundingClientRect').mockReturnValue(rect(0, 500, 240, 0))
    Object.defineProperty(list, 'clientHeight', { configurable: true, value: 500 })
    Object.defineProperty(list, 'scrollHeight', { configurable: true, value: 500 })
  }
  const inner = list?.firstElementChild as HTMLElement | null
  if (inner) vi.spyOn(inner, 'getBoundingClientRect').mockReturnValue(rect(0, 500, 240, 0))
  const rows = [...container.querySelectorAll<HTMLElement>('[data-layer-id]')]
  rows.forEach((row, index) => {
    vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(rect(index * 25, 25, 240, 0))
  })
  document.elementFromPoint = (_x: number, y: number) => {
    const idx = Math.floor(y / 25)
    return rows[idx] ?? list ?? null
  }
  return rows
}

describe('#6628 Layer tree drag/drop, search & type filters, Sketch focus mode, Dev Mode rename', () => {
  test('populated component can drop into componentSet and existing variants can reorder', () => {
    const doc = blank('Variant set drag')
    const cs = node('frame', 0, 0, 320, 200); cs.componentSet = true
    const v1 = node('frame', 10, 10, 80, 60); v1.name = 'State=Default'; v1.component = { variants: { State: 'Default' }, properties: {} }
    const v1Child = node('rectangle', 8, 8, 30, 20); v1.children = [v1Child.id]
    const v2 = node('frame', 110, 10, 80, 60); v2.name = 'State=Hover'; v2.component = { variants: { State: 'Hover' }, properties: {} }
    const v2Child = node('text', 8, 8, 40, 20); v2Child.text = 'Hover'; v2.children = [v2Child.id]
    const outside = node('frame', 400, 10, 80, 60); outside.name = 'State=Active'; outside.component = { variants: { State: 'Active' }, properties: {} }
    const outChild = node('ellipse', 5, 5, 24, 24); outside.children = [outChild.id]
    cs.children = [v1.id, v2.id]
    for (const n of [cs, v1, v1Child, v2, v2Child, outside, outChild]) doc.nodes[n.id] = n
    doc.pages[0].children = [cs.id, outside.id]
    stampKeys(doc, v1.id); stampKeys(doc, v2.id); stampKeys(doc, outside.id)
    editor = new Editor(doc)

    expect(canReparentRoots(editor.state.doc, cs.id, [outside.id])).toBe(true)
    const addPlan = layerDropPlan(editor.state.doc, editor.state.page, [outside.id], cs.id, 'inside')
    expect(addPlan?.parent).toBe(cs.id)
    expect(editor.reparentMany([outside.id], addPlan!.parent, addPlan?.before)?.status).toBe('committed')
    expect(allParents(editor.state.doc).get(outside.id)).toBe(cs.id)

    expect(canReparentRoots(editor.state.doc, cs.id, [v1.id])).toBe(true)
    expect(editor.reparentMany([v1.id], cs.id)?.status).toBe('committed')
    expect(editor.state.doc.nodes[cs.id].children.at(-1)).toBe(v1.id)
  })

  test('search filter does not fake-expand containers with zero matching children or nest siblings inside them', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Search fake expand')
    const cardOne = node('frame', 0, 0, 120, 80); cardOne.name = 'Card One'
    const innerRect = node('rectangle', 10, 10, 40, 30); innerRect.name = 'Inner Shape'
    cardOne.children = [innerRect.id]
    const cardTwo = node('frame', 160, 0, 120, 80); cardTwo.name = 'Card Two'
    const cardThree = node('frame', 320, 0, 120, 80); cardThree.name = 'Card Three'
    const matchChild = node('rectangle', 5, 5, 30, 20); matchChild.name = 'Card Badge'
    cardThree.children = [matchChild.id]
    for (const n of [cardOne, innerRect, cardTwo, cardThree, matchChild]) doc.nodes[n.id] = n
    doc.pages[0].children = [cardThree.id, cardTwo.id, cardOne.id]
    editor = new Editor(doc)
    await renderLayers(editor)

    const searchInput = mount!.querySelector<HTMLInputElement>('.layer-search input')!
    expect(searchInput).not.toBeNull()
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(searchInput, 'Card')
      searchInput.dispatchEvent(new Event('input', { bubbles: true }))
      for (let i = 0; i < 6; i++) await Promise.resolve()
    })

    const cardOneRow = mount!.querySelector<HTMLElement>(`[data-layer-id="${cardOne.id}"]`)!
    const cardTwoRow = mount!.querySelector<HTMLElement>(`[data-layer-id="${cardTwo.id}"]`)!
    const cardThreeRow = mount!.querySelector<HTMLElement>(`[data-layer-id="${cardThree.id}"]`)!
    expect(cardOneRow.getAttribute('aria-expanded')).toBe('false')
    expect(cardThreeRow.getAttribute('aria-expanded')).toBe('true')

    const rows = stubVirtualListGeometry(mount!)
    const oneIndex = rows.findIndex(r => r.dataset.layerId === cardOne.id)
    const twoIndex = rows.findIndex(r => r.dataset.layerId === cardTwo.id)
    expect(oneIndex).toBeGreaterThanOrEqual(0)
    expect(twoIndex).toBeGreaterThanOrEqual(0)

    // Drag Card Two onto the bottom 12% of Card One (y = oneIndex*25 + 22):
    // Card One has no visible child rows, so this must reorder below Card One, NOT nest inside it.
    await act(async () => {
      cardTwoRow.dispatchEvent(makePointerEvent('pointerdown', { clientX: 60, clientY: twoIndex * 25 + 12 }))
      window.dispatchEvent(makePointerEvent('pointermove', { clientX: 60, clientY: oneIndex * 25 + 22 }))
      window.dispatchEvent(makePointerEvent('pointerup', { clientX: 60, clientY: oneIndex * 25 + 22 }))
      for (let i = 0; i < 4; i++) await Promise.resolve()
    })

    expect(allParents(editor.state.doc).get(cardTwo.id)).toBe(editor.state.page)
    expect(editor.state.doc.nodes[cardOne.id].children).toEqual([innerRect.id])
  })

  test('type filter blocks silent reparenting across hidden frames while allowing same-parent reorder', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Type filter')
    const frameA = node('frame', 0, 0, 200, 120); frameA.name = 'Frame A'
    const titleA1 = node('text', 10, 10, 80, 24); titleA1.name = 'Title A1'; titleA1.text = 'A1'
    const titleA2 = node('text', 10, 40, 80, 24); titleA2.name = 'Title A2'; titleA2.text = 'A2'
    frameA.children = [titleA1.id, titleA2.id]
    const frameB = node('frame', 240, 0, 200, 120); frameB.name = 'Frame B'
    const titleB = node('text', 10, 10, 80, 24); titleB.name = 'Title B'; titleB.text = 'B'
    frameB.children = [titleB.id]
    for (const n of [frameA, titleA1, titleA2, frameB, titleB]) doc.nodes[n.id] = n
    doc.pages[0].children = [frameB.id, frameA.id]
    editor = new Editor(doc)
    await renderLayers(editor)

    // Turn on Text type filter.
    const textFilter = [...mount!.querySelectorAll<HTMLButtonElement>('[data-layer-filter], .layer-filter-popover button, .sketch-layer-filter button, input[type="checkbox"]')]
      .find(el => (el.getAttribute('data-layer-filter') === 'text') || el.textContent?.toLowerCase().includes('text') || el.getAttribute('aria-label')?.toLowerCase().includes('text'))
    expect(textFilter).toBeTruthy()
    await act(async () => {
      textFilter!.click()
      for (let i = 0; i < 4; i++) await Promise.resolve()
    })

    // Frames are hidden; only depth-0 text rows are shown.
    expect(mount!.querySelector(`[data-layer-id="${frameA.id}"]`)).toBeNull()
    expect(mount!.querySelector(`[data-layer-id="${frameB.id}"]`)).toBeNull()
    const rows = stubVirtualListGeometry(mount!)
    const a1Idx = rows.findIndex(r => r.dataset.layerId === titleA1.id)
    const a2Idx = rows.findIndex(r => r.dataset.layerId === titleA2.id)
    const bIdx = rows.findIndex(r => r.dataset.layerId === titleB.id)
    expect(a1Idx).toBeGreaterThanOrEqual(0)
    expect(bIdx).toBeGreaterThanOrEqual(0)

    // Attempt cross-frame drag: Title A1 -> below Title B (different hidden parent Frame B).
    await act(async () => {
      rows[a1Idx].dispatchEvent(makePointerEvent('pointerdown', { clientX: 60, clientY: a1Idx * 25 + 12 }))
      window.dispatchEvent(makePointerEvent('pointermove', { clientX: 60, clientY: bIdx * 25 + 22 }))
      window.dispatchEvent(makePointerEvent('pointerup', { clientX: 60, clientY: bIdx * 25 + 22 }))
      for (let i = 0; i < 4; i++) await Promise.resolve()
    })
    expect(allParents(editor.state.doc).get(titleA1.id)).toBe(frameA.id)
    expect(editor.state.doc.nodes[frameB.id].children).toEqual([titleB.id])

    // Same-parent reorder: Title A1 -> above Title A2 (both inside Frame A) still succeeds.
    const rowsAfter = stubVirtualListGeometry(mount!)
    const nextA1 = rowsAfter.findIndex(r => r.dataset.layerId === titleA1.id)
    const nextA2 = rowsAfter.findIndex(r => r.dataset.layerId === titleA2.id)
    await act(async () => {
      rowsAfter[nextA1].dispatchEvent(makePointerEvent('pointerdown', { clientX: 60, clientY: nextA1 * 25 + 12 }))
      window.dispatchEvent(makePointerEvent('pointermove', { clientX: 60, clientY: nextA2 * 25 + 2 }))
      window.dispatchEvent(makePointerEvent('pointerup', { clientX: 60, clientY: nextA2 * 25 + 2 }))
      for (let i = 0; i < 4; i++) await Promise.resolve()
    })
    expect(allParents(editor.state.doc).get(titleA1.id)).toBe(frameA.id)
    expect(editor.state.doc.nodes[frameA.id].children).toEqual([titleA2.id, titleA1.id])
  })

  test('Sketch focus mode (when enabled) keeps target frames visible mid-drag for cross-frame reparenting', async () => {
    interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
    const doc = blank('Sketch focus drag')
    const frameA = node('frame', 0, 0, 160, 120); frameA.name = 'Frame A'
    const rectA = node('rectangle', 10, 10, 40, 30); rectA.name = 'Rect A'
    frameA.children = [rectA.id]
    const frameB = node('frame', 200, 0, 160, 120); frameB.name = 'Frame B'
    const rectB = node('rectangle', 10, 10, 40, 30); rectB.name = 'Rect B'
    frameB.children = [rectB.id]
    for (const n of [frameA, rectA, frameB, rectB]) doc.nodes[n.id] = n
    doc.pages[0].children = [frameB.id, frameA.id]
    editor = new Editor(doc)
    await renderLayers(editor)

    // Focus mode defaults to OFF in Sketch (#8129); enable it explicitly before testing mid-drag visibility.
    const focusBtn = mount!.querySelector<HTMLButtonElement>('.sketch-focus-list')!
    expect(focusBtn.getAttribute('aria-pressed')).toBe('false')
    await act(async () => {
      focusBtn.click()
      for (let i = 0; i < 4; i++) await Promise.resolve()
    })
    expect(focusBtn.getAttribute('aria-pressed')).toBe('true')
    const rows = stubVirtualListGeometry(mount!)
    const rectAIdx = rows.findIndex(r => r.dataset.layerId === rectA.id)
    const frameBIdx = rows.findIndex(r => r.dataset.layerId === frameB.id)
    expect(rectAIdx).toBeGreaterThanOrEqual(0)
    expect(frameBIdx).toBeGreaterThanOrEqual(0)

    // Start drag on Rect A and move >4px (triggers editor.select([rectA.id])): Frame B must STAY mounted!
    await act(async () => {
      rows[rectAIdx].dispatchEvent(makePointerEvent('pointerdown', { clientX: 60, clientY: rectAIdx * 25 + 12 }))
      window.dispatchEvent(makePointerEvent('pointermove', { clientX: 60, clientY: rectAIdx * 25 + 20 }))
      for (let i = 0; i < 4; i++) await Promise.resolve()
    })
    expect(editor.state.selection).toEqual([rectA.id])
    expect(mount!.querySelector(`[data-layer-id="${frameB.id}"]`)).not.toBeNull()

    // Re-stub geometry (rows remain stable) and drop inside Frame B.
    const liveRows = stubVirtualListGeometry(mount!)
    const liveFrameBIdx = liveRows.findIndex(r => r.dataset.layerId === frameB.id)
    await act(async () => {
      window.dispatchEvent(makePointerEvent('pointermove', { clientX: 60, clientY: liveFrameBIdx * 25 + 12 }))
      window.dispatchEvent(makePointerEvent('pointerup', { clientX: 60, clientY: liveFrameBIdx * 25 + 12 }))
      for (let i = 0; i < 4; i++) await Promise.resolve()
    })
    expect(allParents(editor.state.doc).get(rectA.id)).toBe(frameB.id)
  })

  test('entering Figma Dev Mode immediately cancels an active inline layer rename and blocks submission', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Dev rename cancel')
    const box = node('rectangle', 0, 0, 80, 60); box.name = 'Original Name'
    doc.nodes[box.id] = box; doc.pages[0].children = [box.id]
    editor = new Editor(doc)
    editor.select([box.id])
    await renderLayers(editor)

    await act(async () => { editor?.set({ renamingLayer: box.id }) })
    const renameInput = mount!.querySelector<HTMLInputElement>('.layer-rename input')!
    expect(renameInput).not.toBeNull()
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(renameInput, 'HackedInDevMode')
      renameInput.dispatchEvent(new Event('input', { bubbles: true }))
    })

    // Switch into Dev Mode while inline rename is active.
    await act(async () => {
      setFigmaDevMode(true)
      for (let i = 0; i < 4; i++) await Promise.resolve()
    })
    expect(mount!.querySelector('.layer-rename input')).toBeNull()
    expect(editor.state.renamingLayer).toBeNull()
    expect(editor.state.doc.nodes[box.id].name).toBe('Original Name')
  })
})

describe('#6629 Paste structural guards, real-bounds alignment, prototype startNode, Dev Mode tree menu', () => {
  test('Paste Here, Paste in Place, and Paste Over Selection enforce canReparentRoots without invalid nesting or errors', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Paste guards')
    const frame = node('frame', 100, 100, 200, 200)
    const rectInFrame = node('rectangle', 20, 20, 50, 50)
    frame.children = [rectInFrame.id]
    const section = node('section', 400, 100, 160, 160)
    const comp = node('frame', 700, 100, 180, 180)
    comp.component = { variants: {}, properties: {} }
    const compSet = node('frame', 1000, 100, 240, 200); compSet.componentSet = true
    const variant = node('frame', 10, 10, 80, 60); variant.name = 'State=A'
    variant.component = { variants: { State: 'A' }, properties: {} }
    compSet.children = [variant.id]
    for (const n of [frame, rectInFrame, section, comp, compSet, variant]) doc.nodes[n.id] = n
    doc.pages[0].children = [frame.id, section.id, comp.id, compSet.id]
    stampKeys(doc, comp.id); stampKeys(doc, variant.id)
    editor = new Editor(doc)

    // 1. Section -> Paste Here onto ordinary Frame falls back to page root (never nested into frame.children).
    editor.select([section.id]); editor.copy()
    editor.paste(false, { x: 150, y: 150 })
    const pastedHereSection = editor.state.selection[0]
    expect(pastedHereSection).toBeTruthy()
    expect(allParents(editor.state.doc).get(pastedHereSection)).toBe(editor.state.page)
    expect(editor.state.doc.nodes[frame.id].children).toEqual([rectInFrame.id])

    // 2. Section -> Paste in Place with Frame selected falls back to page root.
    editor.select([frame.id])
    editor.paste(true)
    const pastedInPlaceSection = editor.state.selection[0]
    expect(allParents(editor.state.doc).get(pastedInPlaceSection)).toBe(editor.state.page)
    expect(editor.state.doc.nodes[frame.id].children).toEqual([rectInFrame.id])

    // 3. Section -> Paste Over Selection onto ordinary Frame falls back to page root.
    editor.select([section.id])
    const sectionPacket = editor.exportClipboard(false)!
    const overFramePlan = planPasteOverSelection(editor.state.doc, editor.state.page, [frame.id], sectionPacket, 'figma-like')
    editor.change('覆盖粘贴', draft => applyPasteOverPlan(draft, editor!.state.doc, overFramePlan.document), overFramePlan.selection)
    expect(allParents(editor.state.doc).get(overFramePlan.selection[0])).toBe(editor.state.page)
    expect(editor.state.doc.nodes[frame.id].children).toEqual([rectInFrame.id])

    // 4. ComponentSet -> Paste Here onto Component falls back to page root cleanly (no kernel error).
    editor.select([compSet.id]); editor.copy()
    editor.set({ message: '' })
    editor.paste(false, { x: 750, y: 150 })
    expect(editor.state.doc.nodes[comp.id].children).toEqual([])
    expect(allParents(editor.state.doc).get(editor.state.selection[0])).toBe(editor.state.page)

    // 5. Component (pasted as instance of self) -> Paste Here onto same Component falls back cleanly (no cyclic error).
    editor.select([comp.id]); editor.copy()
    editor.paste(false, { x: 750, y: 150 })
    expect(editor.state.doc.nodes[comp.id].children).toEqual([])
    expect(editor.state.doc.nodes[editor.state.selection[0]]?.instance?.componentId).toBe(comp.id)
    expect(allParents(editor.state.doc).get(editor.state.selection[0])).toBe(editor.state.page)

    // 6. Ordinary Rectangle -> Paste Over Selection onto ComponentSet variant falls back to page root cleanly.
    editor.select([rectInFrame.id])
    const rectPacket = editor.exportClipboard(false)!
    const overVariantPlan = planPasteOverSelection(editor.state.doc, editor.state.page, [variant.id], rectPacket, 'figma-like')
    expect(overVariantPlan.selection).toHaveLength(1)
    expect(allParents(overVariantPlan.document).get(overVariantPlan.selection[0])).toBe(editor.state.page)
  })

  test('Paste to Replace and Paste Over Selection measure real bounds on offset vectors and groups with moved children', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Bounds alignment')
    const offsetVec = node('vector', 0, 0, 80, 60)
    offsetVec.network = {
      vertices: [
        { id: 'v0', x: 300, y: 400 },
        { id: 'v1', x: 380, y: 400 },
        { id: 'v2', x: 380, y: 460 },
        { id: 'v3', x: 300, y: 460 },
      ],
      edges: [
        { id: 'e0', from: 'v0', to: 'v1' },
        { id: 'e1', from: 'v1', to: 'v2' },
        { id: 'e2', from: 'v2', to: 'v3' },
        { id: 'e3', from: 'v3', to: 'v0' },
      ],
      fillRule: 'nonzero',
    }
    const movedGroup = node('group', 200, 300, 100, 100)
    const movedChild = node('rectangle', 500, 400, 130, 70)
    movedGroup.children = [movedChild.id]
    const replacement = node('rectangle', 10, 20, 50, 40)
    replacement.fills = [paint('#0d99ff')]
    for (const n of [offsetVec, movedGroup, movedChild, replacement]) doc.nodes[n.id] = n
    doc.pages[0].children = [offsetVec.id, movedGroup.id, replacement.id]
    editor = new Editor(doc)

    // Paste to Replace on offset vector -> lands at (300, 400), NOT (0, 0).
    editor.select([replacement.id]); editor.copy()
    editor.select([offsetVec.id]); editor.pasteToSelection(true)
    const repVec = editor.state.doc.nodes[editor.state.selection[0]]
    expect(repVec.transform[4]).toBeCloseTo(300, 2)
    expect(repVec.transform[5]).toBeCloseTo(400, 2)

    // Paste to Replace on group with moved child -> lands at (700, 700), NOT (200, 300).
    editor.select([replacement.id]); editor.copy()
    editor.select([movedGroup.id]); editor.pasteToSelection(true)
    const repGroup = editor.state.doc.nodes[editor.state.selection[0]]
    expect(repGroup.transform[4]).toBeCloseTo(700, 2)
    expect(repGroup.transform[5]).toBeCloseTo(700, 2)

    // Undo back and verify Paste Over Selection on group with moved child ALSO lands at (700, 700).
    editor.undo()
    editor.select([replacement.id])
    const packet = editor.exportClipboard(false)!
    const overGroupPlan = planPasteOverSelection(editor.state.doc, editor.state.page, [movedGroup.id], packet, 'figma-like')
    const pastedOver = overGroupPlan.document.nodes[overGroupPlan.selection[0]]
    const box = bounds(boxPoints({ x: 0, y: 0, width: pastedOver.width, height: pastedOver.height }).map(pt => apply(worldMatrix(overGroupPlan.document, pastedOver.id), pt)))
    expect(box.x).toBeCloseTo(700, 2)
    expect(box.y).toBeCloseTo(700, 2)
  })

  test('Paste Over Selection of a prototype startNode frame succeeds in same doc (1 target) and new doc (2 targets)', () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    const doc = blank('Proto start source')
    doc.schemaVersion = 12
    const startFrame = node('frame', 0, 0, 120, 120)
    const targetA = node('frame', 200, 0, 120, 120)
    doc.nodes = { [startFrame.id]: startFrame, [targetA.id]: targetA }
    doc.pages[0].children = [startFrame.id, targetA.id]
    doc.prototype = { startNode: startFrame.id, interactions: {} }
    editor = new Editor(doc)
    editor.select([startFrame.id])
    const packet = editor.exportClipboard(false)!

    // Same document with 1 target: succeeds and keeps original startNode.
    const samePlan = planPasteOverSelection(editor.state.doc, editor.state.page, [targetA.id], packet, 'figma-like')
    expect(samePlan.selection).toHaveLength(1)
    expect(samePlan.document.prototype?.startNode).toBe(startFrame.id)

    // New document with 2 targets: succeeds without conflicting-startNode error.
    const freshDoc = blank('Fresh target doc')
    freshDoc.schemaVersion = 12
    const t1 = node('rectangle', 0, 0, 80, 80)
    const t2 = node('rectangle', 200, 0, 80, 80)
    freshDoc.nodes = { [t1.id]: t1, [t2.id]: t2 }
    freshDoc.pages[0].children = [t1.id, t2.id]
    const freshPlan = planPasteOverSelection(freshDoc, freshDoc.pages[0].id, [t1.id, t2.id], packet, 'figma-like')
    expect(freshPlan.selection).toHaveLength(2)
    expect(freshPlan.document.prototype?.startNode).toBe(freshPlan.selection[0])
  })

  test('Figma Dev Mode layer context menu retains read-only expand/collapse tree actions', async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'en' })
    setFigmaDevMode(true)
    const doc = blank('Dev menu')
    const box = node('rectangle', 0, 0, 60, 40)
    doc.nodes[box.id] = box; doc.pages[0].children = [box.id]
    editor = new Editor(doc)
    editor.select([box.id])
    const onCollapseLayers = vi.fn()
    const onExpandAllLayers = vi.fn()
    const onCollapseOtherLayers = vi.fn()
    await act(async () => {
      root?.render(
        <CanvasContextMenu
          editor={editor!}
          x={120}
          y={120}
          origin="layers"
          worldPoint={{ x: 0, y: 0 }}
          onClose={() => {}}
          onCollapseLayers={onCollapseLayers}
          onExpandAllLayers={onExpandAllLayers}
          onCollapseOtherLayers={onCollapseOtherLayers}
        />,
      )
      for (let i = 0; i < 4; i++) await Promise.resolve()
    })

    const buttons = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
    const labels = buttons.map(b => b.textContent?.trim() ?? '')
    expect(labels.some(l => l.includes('Expand all layers'))).toBe(true)
    expect(labels.some(l => l.includes('Collapse other layers'))).toBe(true)
    expect(labels.some(l => l.includes('Collapse layers'))).toBe(true)

    buttons.find(b => b.textContent?.includes('Expand all layers'))?.click()
    expect(onExpandAllLayers).toHaveBeenCalledTimes(1)
  })
})

describe('#6614 Standard Figma Design tool reconciliation', () => {
  test.each(['eraser', 'paint-bucket', 'measure', 'annotate', 'crop'] as const)(
    'reconcileUiModeTool retires %s to select when entering standard Figma Design',
    (tool) => {
      const doc = blank('Tool isolation')
      const rectNode = node('rectangle', 0, 0, 80, 60)
      doc.nodes[rectNode.id] = rectNode; doc.pages[0].children = [rectNode.id]
      editor = new Editor(doc)
      editor.set({ tool })
      expect(editor.state.tool).toBe(tool)
      reconcileUiModeTool(editor, 'figma')
      expect(editor.state.tool).toBe('select')
    },
  )
})
