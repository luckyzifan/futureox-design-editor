// @vitest-environment jsdom
// #5408: Sketch symbol/component creation undo-redo selection, Option-drag
// duplication guards, resizesContent=false symbol instances, partial
// finishCanvasMove selection, and vector zero-snap preview reset.
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { SketchSymbolDialog } from './SketchSymbolDialog'
import { componentFixture } from './component-fixtures'
import { interfacePreference } from './interface-preference'
import { blank, defaultSizing, node, type DesignDocument } from './model'
import { createSketchSymbol } from './sketch-symbol'
import { sketchFrameAdjustsContent, sketchFrameContentPatches } from './sketch-frame-resize'
import { setSketchNodeBinding } from './sketch-node-bindings'
import { allParents } from './geometry'
import { editablePointNetwork } from './editable-network'
import { pointNetworkPatch } from './vector-point-corners'
import { previewVectorVertexDrag } from './vector-edit-gestures'
import type { Drag } from './canvas-types'

const editors: Editor[] = []
const roots: Array<{ root: Root; host: HTMLElement }> = []
const previous = interfacePreference.getSnapshot()

beforeEach(() => {
  ;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  interfacePreference.reset()
  document.body.replaceChildren()
})

afterEach(async () => {
  for (const { root, host } of roots.splice(0)) {
    await act(async () => root.unmount())
    host.remove()
  }
  for (const editor of editors.splice(0)) editor.dispose()
  interfacePreference.set(previous)
  document.body.replaceChildren()
})

function editorFor(doc: DesignDocument) {
  const editor = new Editor(doc)
  editors.push(editor)
  return editor
}

function mount(element: React.ReactElement) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  roots.push({ root, host })
  act(() => { root.render(element) })
  return host
}

test('#5408.1 Sketch symbol dialog creation redo restores the instance on the active page', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Symbol redo selection')
  const page = doc.pages[0]
  const button = node('rectangle', 20, 20, 100, 40)
  button.name = 'Btn'
  doc.nodes[button.id] = button
  page.children.push(button.id)
  const editor = editorFor(doc)
  editor.select([button.id])
  mount(
    <SketchSymbolDialog
      editor={editor}
      target={{ ids: [button.id], documentId: doc.id, page: page.id, generation: editor.sessionGeneration }}
      onClose={() => {}}
    />,
  )
  const form = document.querySelector<HTMLFormElement>('[role="dialog"] form')!
  expect(form).not.toBeNull()
  await act(async () => { form.requestSubmit() })
  const instanceId = editor.state.selection[0]
  expect(instanceId).toBeTruthy()
  expect(instanceId).not.toBe(button.id)
  expect(editor.state.page).toBe(page.id)
  expect(editor.state.doc.nodes[instanceId].instance?.componentId).toBeTruthy()
  expect(allParents(editor.state.doc).has(instanceId)).toBe(true)
  expect(allParents(editor.state.doc).get(instanceId)).toBe(page.id)

  await act(async () => { editor.undo() })
  expect(editor.state.page).toBe(page.id)
  expect(editor.state.selection).toEqual([button.id])

  await act(async () => { editor.redo() })
  expect(editor.state.page).toBe(page.id)
  expect(editor.state.selection).toEqual([instanceId])
  expect(allParents(editor.state.doc).get(instanceId)).toBe(page.id)
})

test('#5408.1 component creation and insertion redo restore their own roots', () => {
  const doc = blank('Component redo selection')
  const shapes = [
    node('rectangle', 0, 0, 100, 60),
    node('rectangle', 20, 0, 100, 60),
    node('rectangle', 40, 0, 100, 60),
    node('rectangle', 60, 0, 100, 60),
    node('rectangle', 80, 0, 100, 60),
  ]
  doc.nodes = Object.fromEntries(shapes.map(shape => [shape.id, shape]))
  doc.pages[0].children.push(...shapes.map(shape => shape.id))
  const editor = editorFor(doc)
  editor.select([shapes[0].id])
  const root = editor.createComponent()
  expect(editor.state.selection).toEqual([root])
  editor.undo()
  editor.redo()
  expect(editor.state.selection).toEqual([root])
  expect(root).not.toBe(shapes[0].id)

  editor.select([shapes[1].id, shapes[2].id])
  const result = editor.createSelectedComponents(false)
  expect(result.status).toBe('committed')
  const created = [...editor.state.selection]
  expect(created).toHaveLength(2)
  expect(created).not.toContain(shapes[1].id)
  expect(created).not.toContain(shapes[2].id)
  editor.undo()
  editor.redo()
  expect(editor.state.selection).toEqual(created)

  editor.select([shapes[3].id, shapes[4].id])
  const setResult = editor.createSelectedComponents(true)
  expect(setResult.status).toBe('committed')
  const setSelection = [...editor.state.selection]
  expect(setSelection).toHaveLength(1)
  editor.undo()
  editor.redo()
  expect(editor.state.selection).toEqual(setSelection)

  const instanceId = editor.insertComponent(root, { x: 300, y: 10 })
  expect(editor.state.selection).toEqual([instanceId])
  editor.undo()
  editor.redo()
  expect(editor.state.selection).toEqual([instanceId])
})

test('#5408.1 Editor.change selection array records the post-commit selection for every created id', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'en' })
  const doc = blank('Sketch symbol selection')
  const page = doc.pages[0]
  const source = node('rectangle', 10, 10, 80, 40)
  source.name = 'Source'
  doc.nodes[source.id] = source
  page.children.push(source.id)
  const editor = editorFor(doc)
  editor.select([source.id])
  const selected: string[] = []
  const result = editor.change('Create symbol', draft => {
    selected.push(createSketchSymbol(draft, [source.id], page.id, 'Source', '', 'Components'))
  }, selected)
  expect(result.status).toBe('committed')
  const instanceId = selected[0]
  expect(editor.state.selection).toEqual([instanceId])
  expect(allParents(editor.state.doc).get(instanceId)).toBe(page.id)
  editor.undo()
  expect(editor.state.selection).toEqual([source.id])
  editor.redo()
  expect(editor.state.page).toBe(page.id)
  expect(editor.state.selection).toEqual([instanceId])
  expect(allParents(editor.state.doc).get(instanceId)).toBe(page.id)
})

test('#5408.2 moveDuplication rejects symbol instance internals before changing structure', () => {
  const { doc, ids } = componentFixture()
  const editor = editorFor(structuredClone(doc))
  const internal = editor.state.doc.nodes[ids.a].children[0]
  expect(internal).toBeTruthy()
  const before = editor.state.doc
  editor.select([internal])
  editor.begin('Option-drag copy')
  let thrown: unknown
  try { editor.moveDuplication(true, [internal]) } catch (error) { thrown = error }
  expect(thrown).toMatchObject({ code: 'instance_structure' })
  expect(editor.state.doc).toBe(before)
  expect(() => editor.preview({})).not.toThrow()
  editor.cancel()
  expect(editor.state.doc).toBe(before)
})

test('#5408.3 resizesContent=false never resizes Sketch symbol instance internals through frame content patches', () => {
  const doc = blank('Symbol instance resize')
  const master = node('frame', 0, 0, 120, 60)
  master.component = { variants: {}, properties: {} }
  const innerFrame = node('frame', 0, 0, 60, 30)
  innerFrame.name = 'Inner frame'
  innerFrame.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
  innerFrame.constraints = { horizontal: 'scale', vertical: 'scale', referenceWidth: 120, referenceHeight: 60 }
  master.children = [innerFrame.id]
  const instance = node('frame', 200, 0, 120, 60)
  instance.instance = { componentId: master.id, overrides: {}, propertyValues: {} }
  const instanceChild = node('frame', 0, 0, 60, 30)
  instanceChild.instanceOrigin = { owner: instance.id, source: innerFrame.id, key: innerFrame.id }
  instanceChild.sizing = { ...defaultSizing(), width: 'fixed', height: 'fixed' }
  instanceChild.constraints = { horizontal: 'scale', vertical: 'scale', referenceWidth: 120, referenceHeight: 60 }
  instance.children = [instanceChild.id]
  doc.nodes = { [master.id]: master, [innerFrame.id]: innerFrame, [instance.id]: instance, [instanceChild.id]: instanceChild }
  doc.pages[0].children = [master.id, instance.id]
  setSketchNodeBinding(doc, instance, 'sketchLayerFlags', JSON.stringify({ resizesContent: false }))
  setSketchNodeBinding(doc, instanceChild, 'sketchLayerFlags', JSON.stringify({ resizesContent: false }))

  expect(sketchFrameAdjustsContent(doc, instance)).toBe(true)
  expect(sketchFrameAdjustsContent(doc, instanceChild)).toBe(true)
  expect(sketchFrameContentPatches(doc, instance.id, { width: 240, height: 60 })).toBeUndefined()
  expect(sketchFrameContentPatches(doc, instanceChild.id, { width: 120, height: 30 })).toBeUndefined()
  const editor = editorFor(doc)
  editor.updateProperties([instance.id], target => {
    target.width = 240
    expect(sketchFrameContentPatches(doc, instance.id, { width: 240, height: 60, sizing: target.sizing })).toBeUndefined()
  }, 'Resize instance')
  const overrides = editor.state.doc.nodes[instance.id].instance?.overrides ?? {}
  expect(Object.keys(overrides).every(key => key === '$root')).toBe(true)
  expect(JSON.stringify(overrides)).not.toContain('constraints')
})

test('#5408.4 finishCanvasMove reparenting only some selected layers keeps the full selection through undo/redo', () => {
  const doc = blank('Partial remount selection')
  const art = node('frame', 0, 0, 200, 200)
  const ca = node('rectangle', 20, 20, 40, 40)
  const cb = node('rectangle', 260, 20, 40, 40)
  art.children = [ca.id]
  doc.nodes = { [art.id]: art, [ca.id]: ca, [cb.id]: cb }
  doc.pages[0].children = [art.id, cb.id]
  const editor = editorFor(doc)
  editor.select([ca.id, cb.id])
  const before = editor.state.doc
  editor.begin('Move layers')
  editor.finishCanvasMove({ x: 50, y: 50 })
  expect(editor.state.selection).toEqual([ca.id, cb.id])
  const result = editor.commit()
  expect(result?.status).toBe('committed')
  expect(editor.state.selection).toEqual([ca.id, cb.id])
  expect(allParents(editor.state.doc).get(ca.id)).toBe(art.id)
  expect(allParents(editor.state.doc).get(cb.id)).toBe(art.id)
  editor.undo()
  expect(editor.state.selection).toEqual([ca.id, cb.id])
  expect(editor.state.doc).toEqual(before)
  editor.redo()
  expect(editor.state.selection).toEqual([ca.id, cb.id])
  expect(allParents(editor.state.doc).get(cb.id)).toBe(art.id)
})

test('#5408.5 vertex drag snap back to its start resets the preview and marks zero offset', () => {
  const doc = blank('Vector zero snap')
  const shape = node('rectangle', 0, 0, 100, 100)
  doc.nodes[shape.id] = shape
  doc.pages[0].children.push(shape.id)
  const editor = editorFor(doc)
  editor.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false })
  editor.select([shape.id])
  editor.begin('Move vector vertex')
  const editable = editablePointNetwork(shape, false)
  const nodeSnapshot = { ...structuredClone(shape), network: editable }
  const anchor = editable.vertices[0]
  const sizes = {
    [shape.id]: {
      width: shape.width, height: shape.height, transform: [...shape.transform] as [number, number, number, number, number, number],
      sizing: shape.sizing, network: shape.network,
    },
  }
  const drag = {
    pointerId: 1, session: editor.sessionGeneration, page: editor.state.page, kind: 'vertex',
    start: { x: anchor.x, y: anchor.y }, screen: { x: anchor.x, y: anchor.y }, view: editor.state.view,
    ids: [shape.id], matrices: { [shape.id]: shape.transform }, parentMatrices: {}, box: { x: 0, y: 0, width: 100, height: 100 },
    node: nodeSnapshot, vertex: anchor.id, vertices: [anchor.id], sizes,
    originSelection: [shape.id], moved: false, lastScreen: { x: anchor.x, y: anchor.y },
    lastModifiers: { shiftKey: false, altKey: false, ctrlKey: false, metaKey: false },
  } as unknown as Drag
  const modifiers = { shiftKey: false, altKey: false, ctrlKey: false, metaKey: false }
  // Simulate the last non-zero preview sample, then snap the pointer back to
  // the authored anchor while the release screen still differs from the start.
  const movedNetwork = {
    ...editable,
    vertices: editable.vertices.map((vertex, index) => index === 0 ? { ...vertex, x: vertex.x + 20, y: vertex.y + 10 } : vertex),
  }
  editor.preview({ [shape.id]: pointNetworkPatch(nodeSnapshot, movedNetwork) })
  expect(editor.state.doc.nodes[shape.id].network).toBeTruthy()
  previewVectorVertexDrag(editor, drag, { x: anchor.x, y: anchor.y }, { x: anchor.x + 20, y: anchor.y + 10 }, modifiers, 'figma')
  expect(drag.vertexZeroOffset).toBe(true)
  expect(editor.state.doc.nodes[shape.id].network).toBe(shape.network)
  editor.cancel()
  expect(editor.state.doc).toEqual(doc)
})
