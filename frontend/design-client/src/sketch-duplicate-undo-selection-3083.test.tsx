// @vitest-environment jsdom
// #3083: Sketch Ctrl+D followed by Undo restores the source layer selection,
// so the inspector stays on the original layer instead of the page/document.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { Inspector } from './Inspector'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'
import { PendingEditContext } from './pending-edit-context'

let root: Root | undefined
let editor: Editor | undefined

beforeEach(() => {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  interfacePreference.reset()
})
afterEach(async () => {
  await act(async () => root?.unmount())
  editor?.dispose()
  root = editor = undefined
  document.body.replaceChildren()
})

function fixture() {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const doc = blank('Undo selection 3083')
  const frame = node('frame', 0, 0, 240, 260)
  const panel = node('rectangle', 16, 22, 208, 190)
  panel.name = 'Panel'
  frame.children = [panel.id]
  doc.nodes[frame.id] = frame
  doc.nodes[panel.id] = panel
  doc.pages[0].children = [frame.id]
  const instance = new Editor(doc)
  instance.select([panel.id])
  return { instance, panel, frame }
}

test('#3083 Sketch duplicate then undo restores the original layer selection and inspector', async () => {
  const { instance, panel } = fixture()
  editor = instance
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root!.render(
    <PendingEditContext.Provider value={instance}><Inspector editor={instance} /></PendingEditContext.Provider>,
  ))
  expect(document.querySelector(`aside[data-node-id="${panel.id}"]`)).not.toBeNull()
  expect(document.querySelector('[aria-label="页面"]')).toBeNull()

  const before = instance.state.doc
  await act(async () => { expect(instance.duplicate()?.status).toBe('committed') })
  const copyId = instance.state.selection[0]
  expect(copyId).not.toBe(panel.id)
  expect(document.querySelector(`aside[data-node-id="${copyId}"]`)).not.toBeNull()

  await act(async () => instance.undo())
  expect(instance.state.doc).toEqual(before)
  expect(instance.state.selection).toEqual([panel.id])
  // The inspector follows the restored selection instead of falling back to
  // the document/page inspector. This is the exact #3083 symptom.
  expect(document.querySelector(`aside[data-node-id="${panel.id}"]`)).not.toBeNull()
  expect(document.querySelector('[aria-label="页面"]')).toBeNull()

  await act(async () => instance.redo())
  expect(instance.state.selection).toEqual([copyId])
  expect(document.querySelector(`aside[data-node-id="${copyId}"]`)).not.toBeNull()
})

test('#3083 the same selection restoration holds for a top-level Sketch layer', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const doc = blank('Top level undo selection')
  const shape = node('rectangle', 300, 20, 40, 30)
  shape.name = 'Shape'
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const instance = new Editor(doc)
  editor = instance
  instance.select([shape.id])
  const before = instance.state.doc
  const copyId = instance.duplicate()!.status === 'committed' ? instance.state.selection[0] : ''
  expect(copyId).not.toBe(shape.id)
  instance.undo()
  expect(instance.state.doc).toEqual(before)
  expect(instance.state.selection).toEqual([shape.id])
})
