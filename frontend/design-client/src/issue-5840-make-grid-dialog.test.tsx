// Issue #5840: the Make Grid dialog never subscribed to the live canvas drag
// preview (`subscribeMakeGridPreview` / `getMakeGridPreview`), so confirming
// after dragging the canvas handles committed the stale dialog fields (2×2)
// instead of the dragged lattice (e.g. 3×4). jsdom + real Editor through the
// same `adjustMakeGridPreview` seam the canvas handle drag calls; not a
// real-GPU or real-Electron result.
// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node, paint } from './model'
import { SketchMakeGridDialog } from './SketchMakeGridDialog'
import { adjustMakeGridPreview, requestMakeGrid } from './sketch-make-grid'
import { installTestGlobals } from './test-dom'

const roots: Root[] = []
const editors: Editor[] = []

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount())
  for (const editor of editors.splice(0)) editor.dispose()
  document.body.replaceChildren()
  interfacePreference.reset()
})

function gridFixture() {
  const doc = blank('Grid drag preview')
  const first = node('rectangle', 30, 40, 40, 30)
  const second = node('rectangle', 82, 40, 40, 30)
  first.fills = [paint('#111111')]
  second.fills = [paint('#3672a5')]
  doc.nodes[first.id] = first
  doc.nodes[second.id] = second
  doc.pages[0].children = [first.id, second.id]
  const editor = new Editor(doc)
  editors.push(editor)
  editor.select([first.id, second.id])
  return { editor, first, second }
}

function mountGridDialog(editor: Editor) {
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  roots.push(root)
  act(() => root.render(<SketchMakeGridDialog editor={editor} />))
  act(() => { requestMakeGrid(editor) })
  const dialog = document.querySelector('[data-testid="make-grid-dialog"]')
  expect(dialog).not.toBeNull()
  return dialog as HTMLElement
}

test('#5840 confirming Make Grid after a canvas handle drag commits the dragged lattice', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const { editor, first, second } = gridFixture()
  const dialog = mountGridDialog(editor)
  const inputs = () => [...dialog.querySelectorAll('input[role="spinbutton"]')] as HTMLInputElement[]
  // The dialog opens expanded to 2×2 and writes that initial live preview.
  expect(inputs()[0].value).toBe('2')
  expect(inputs()[1].value).toBe('2')

  // The canvas corner-handle drag path: MakeGridCanvasPreview calls
  // adjustMakeGridPreview with the dragged 3×4 lattice while the dialog is open.
  let adjusted = false
  await act(async () => {
    adjusted = adjustMakeGridPreview(editor, { rows: 3, columns: 4, gapX: 12, gapY: 16 })
  })
  expect(adjusted).toBe(true)
  // The dialog must follow the canvas preview (columns-first order per Sketch 2026 #8171) instead of sticking at 2×2.
  expect(inputs()[0].value).toBe('4')
  expect(inputs()[1].value).toBe('3')
  // 12 lattice slots minus the 2 existing selected cells.
  expect(document.querySelector('[role="status"]')?.textContent).toContain('新增 10 个副本')

  act(() => (dialog.querySelector('button[type="submit"]') as HTMLButtonElement).click())
  const selection = editor.state.selection
  expect(selection).toHaveLength(12)
  expect(selection.slice(0, 2)).toEqual([first.id, second.id])
  const placed = selection.map(id => editor.state.doc.nodes[id].transform.slice(4))
  expect(placed[2]).toEqual([134, 40])
  // Last slot: column pitch 40 + 12, row pitch 30 + 16.
  expect(placed[11]).toEqual([186, 132])
  editor.undo()
  expect(editor.state.doc.pages[0].children).toEqual([first.id, second.id])
})

test('#5840 a canvas spacing drag syncs the gap fields and the committed gaps', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  const { editor } = gridFixture()
  const dialog = mountGridDialog(editor)
  const inputs = () => [...dialog.querySelectorAll('input[role="spinbutton"]')] as HTMLInputElement[]

  // Option-drag on a column handle only changes the horizontal gap.
  await act(async () => {
    expect(adjustMakeGridPreview(editor, { rows: 2, columns: 2, gapX: 24.5, gapY: 16 })).toBe(true)
  })
  expect(inputs()[2].value).toBe('24.5')
  expect(document.querySelector('[role="status"]')?.textContent).toContain('新增 2 个副本')

  act(() => (dialog.querySelector('button[type="submit"]') as HTMLButtonElement).click())
  expect(editor.state.selection).toHaveLength(4)
  // Column pitch = cellWidth 40 + dragged gap 24.5.
  expect(editor.state.selection.map(id => editor.state.doc.nodes[id].transform.slice(4)))
    .toEqual([[30, 40], [94.5, 40], [30, 86], [94.5, 86]])
})
