// #3043: the Sketch 2026.4 point inspector exposes a Corners · Selected Point
// heading with the gear smoothing control and the maximum corner toggle.
// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { Editor } from './engine'
import { Inspector } from './Inspector'
import { PendingEditContext } from './pending-edit-context'
import { interfacePreference } from './interface-preference'
import { blank, node, paint, stroke, validateDocument } from './model'
import { decodeDocumentBinary, encodeDocumentBinary } from './kernel/binfmt'
import { editablePointNetwork } from './editable-network'
import { editVectorCornerRadii, editablePointCorner, pointNetworkPatch, setEditablePointCorner } from './vector-point-corners'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | undefined
let editor: Editor | undefined
let host: HTMLDivElement

beforeEach(() => {
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  document.body.replaceChildren()
  host = document.createElement('div')
  document.body.append(host)
})

afterEach(async () => {
  if (root) await act(async () => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  interfacePreference.reset()
  document.body.replaceChildren()
})

async function mountPointInspector() {
  const doc = blank('Point corners')
  const shape = node('vector', 20, 20, 100, 100)
  shape.fills = [paint('#0d99ff')]
  shape.strokes = [stroke()]
  shape.network = {
    fillRule: 'evenodd',
    vertices: [
      { id: 'a', x: 0, y: 0 }, { id: 'b', x: 100, y: 0 },
      { id: 'c', x: 100, y: 100 }, { id: 'd', x: 0, y: 100 },
    ],
    edges: [
      { id: 'ab', from: 'a', to: 'b' }, { id: 'bc', from: 'b', to: 'c' },
      { id: 'cd', from: 'c', to: 'd' }, { id: 'da', from: 'd', to: 'a' },
    ],
  }
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const instance = editor = new Editor(doc)
  instance.select([shape.id])
  instance.set({ tool: 'vector', editingVertex: 'a', editingVertices: ['a'] })
  root = createRoot(host)
  await act(async () => root!.render(
    <PendingEditContext.Provider value={instance}>
      <Inspector editor={instance} />
    </PendingEditContext.Provider>,
  ))
  return shape.id
}

function setRange(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

function selectPoint() {
  editor!.set({ tool: 'vector', editingVertex: 'a', editingVertices: ['a'] })
}

function selectPoints(...ids: string[]) {
  editor!.set({ tool: 'vector', editingVertex: ids[0], editingVertices: ids })
}

function setCornerRadius(id: string, vertexId: string, radius: number) {
  const node = editor!.state.doc.nodes[id]
  const network = editablePointNetwork(node, true)
  const corner = network && editablePointCorner(node, network, vertexId)
  if (!corner) throw new Error(`No editable corner ${vertexId}`)
  editor!.update([id], target => setEditablePointCorner(target, corner, radius), 'setup corner radius')
}

async function commitNumber(input: HTMLInputElement, value: string) {
  await act(async () => {
    input.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
}

test('#3043 selected point exposes Corners · Selected Point, gear smoothing and maximum corner', async () => {
  const id = await mountPointInspector()
  expect(host.querySelector('[data-testid="sketch-point-controls"]')).not.toBeNull()
  expect(host.textContent).toContain('选中点')
  const gear = host.querySelector<HTMLButtonElement>('button[aria-label="圆角设置"]')!
  const max = host.querySelector<HTMLButtonElement>('button[aria-label="切换最大圆角"]')!
  expect(gear).not.toBeNull()
  expect(max).not.toBeNull()
  expect(gear.getAttribute('aria-expanded')).toBe('false')

  await act(async () => max.click())
  let shape = editor!.state.doc.nodes[id]
  expect(shape.vectorGeometry?.cornerSource?.radii[0]).toBe(1e7)
  expect(shape.vectorGeometry?.fill.some(command => typeof command === 'object' && 'cubic' in command)).toBe(true)
  expect(max.getAttribute('aria-pressed')).toBe('true')

  await act(async () => editor!.undo())
  expect(editor!.state.doc.nodes[id].vectorGeometry).toBeUndefined()
  await act(async () => selectPoint())

  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="切换最大圆角"]')!.click())
  expect(editor!.state.doc.nodes[id].vectorGeometry?.cornerSource?.radii[0]).toBe(1e7)
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="圆角设置"]')!.click())
  expect(host.querySelector<HTMLButtonElement>('button[aria-label="圆角设置"]')?.getAttribute('aria-expanded')).toBe('true')
  const smoothing = host.querySelector<HTMLInputElement>('input[aria-label="平滑度"]')!
  expect(smoothing).not.toBeNull()
  expect(smoothing.value).toBe('0')
  await act(async () => setRange(smoothing, '50'))
  shape = editor!.state.doc.nodes[id]
  expect(shape.vectorGeometry?.cornerSource?.smoothing).toBe(0)
  expect(shape.vectorGeometry?.cornerSource?.smoothings).toEqual([0.5, 0, 0, 0])

  const reopened = validateDocument(decodeDocumentBinary(encodeDocumentBinary(editor!.state.doc)))
  expect(reopened.nodes[id].vectorGeometry?.cornerSource?.radii[0]).toBe(1e7)
  expect(reopened.nodes[id].vectorGeometry?.cornerSource?.smoothings).toEqual([0.5, 0, 0, 0])

  await act(async () => editor!.undo())
  expect(editor!.state.doc.nodes[id].vectorGeometry?.cornerSource?.smoothing).toBe(0)
  expect(editor!.state.doc.nodes[id].vectorGeometry?.cornerSource?.smoothings).toBeUndefined()
  expect(host.querySelector('[data-testid="sketch-point-controls"]')).not.toBeNull()
  await act(async () => selectPoint())
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="切换最大圆角"]')!.click())
  expect(editor!.state.doc.nodes[id].vectorGeometry?.cornerSource?.radii[0]).toBe(0)
})

test('#3043 smoothing a selected point keeps every unselected corner curve bit-exact', async () => {
  const id = await mountPointInspector()
  await act(async () => { setCornerRadius(id, 'a', 20); setCornerRadius(id, 'c', 20) })
  const before = editor!.state.doc.nodes[id].vectorGeometry!.fill
  expect(before.some(command => typeof command === 'object' && 'cubic' in command)).toBe(true)

  await act(async () => selectPoint())
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="圆角设置"]')!.click())
  await act(async () => setRange(host.querySelector<HTMLInputElement>('input[aria-label="平滑度"]')!, '50'))
  const shape = editor!.state.doc.nodes[id]
  const source = shape.vectorGeometry!.cornerSource!
  expect(source.smoothing).toBe(0)
  expect(source.smoothings).toEqual([0.5, 0, 0, 0])
  const after = shape.vectorGeometry!.fill
  expect(after).toHaveLength(before.length)
  // Only the selected corner's entry point and its cubic move. The diagonal
  // rounded corner, its adjacent lines and the rest of the contour keep the
  // exact authored control points.
  expect(after.slice(2)).toEqual(before.slice(2))
  expect(after.slice(2).some(command => typeof command === 'object' && 'cubic' in command)).toBe(true)
  expect(editor!.state.doc.schemaVersion).toBe(41)

  const reopened = validateDocument(decodeDocumentBinary(encodeDocumentBinary(editor!.state.doc)))
  expect(reopened.nodes[id].vectorGeometry?.cornerSource?.smoothings).toEqual([0.5, 0, 0, 0])
  // Radius edits from the layer Corners section and anchor edits retain the
  // per-point smoothing that the gear authored.
  const retainedRadii = editVectorCornerRadii(editor!.state.doc.nodes[id].vectorGeometry!, [12, 0, 20, 0])
  expect(retainedRadii.cornerSource?.smoothings).toEqual([0.5, 0, 0, 0])
  const patch = pointNetworkPatch(editor!.state.doc.nodes[id], editablePointNetwork(editor!.state.doc.nodes[id], true))
  expect(patch.vectorGeometry?.cornerSource?.smoothings).toEqual([0.5, 0, 0, 0])
  await act(async () => editor!.undo())
  const restored = editor!.state.doc.nodes[id].vectorGeometry!
  expect(restored.cornerSource?.smoothings).toBeUndefined()
  expect(restored.cornerSource?.smoothing).toBe(0)
  expect(restored.fill).toEqual(before)
})

test('#3043 multi-selected points apply smoothing, maximum and radius as one scoped batch', async () => {
  const id = await mountPointInspector()
  await act(async () => selectPoints('a', 'c'))
  expect(host.textContent).toContain('选中点')
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="切换最大圆角"]')!.click())
  expect(editor!.state.doc.nodes[id].vectorGeometry?.cornerSource?.radii).toEqual([1e7, 0, 1e7, 0])
  expect(host.querySelector<HTMLButtonElement>('button[aria-label="切换最大圆角"]')?.getAttribute('aria-pressed')).toBe('true')
  await act(async () => editor!.undo())
  expect(editor!.state.doc.nodes[id].vectorGeometry).toBeUndefined()
  await act(async () => selectPoints('a', 'c'))

  await commitNumber(host.querySelector<HTMLInputElement>('input[aria-label="顶点圆角"]')!, '16')
  expect(editor!.state.doc.nodes[id].vectorGeometry?.cornerSource?.radii).toEqual([16, 0, 16, 0])
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="圆角设置"]')!.click())
  await act(async () => setRange(host.querySelector<HTMLInputElement>('input[aria-label="平滑度"]')!, '50'))
  let source = editor!.state.doc.nodes[id].vectorGeometry?.cornerSource
  expect(source?.smoothings).toEqual([0.5, 0, 0.5, 0])
  await act(async () => editor!.undo())
  source = editor!.state.doc.nodes[id].vectorGeometry?.cornerSource
  expect(source?.smoothings).toBeUndefined()
  expect(source?.radii).toEqual([16, 0, 16, 0])
  await act(async () => editor!.redo())
  source = editor!.state.doc.nodes[id].vectorGeometry?.cornerSource
  expect(source?.smoothings).toEqual([0.5, 0, 0.5, 0])

  await act(async () => selectPoints('a', 'b', 'c', 'd'))
  const mixedRadius = host.querySelector<HTMLInputElement>('input[aria-label="顶点圆角"]')!
  expect(mixedRadius.placeholder).toBe('混合')
  await commitNumber(mixedRadius, '12')
  expect(editor!.state.doc.nodes[id].vectorGeometry?.cornerSource?.radii).toEqual([12, 12, 12, 12])
  const mixedSmoothing = host.querySelector<HTMLInputElement>('input[aria-label="圆角平滑 %"]')!
  expect(mixedSmoothing.placeholder).toBe('混合')
  await commitNumber(mixedSmoothing, '25')
  source = editor!.state.doc.nodes[id].vectorGeometry?.cornerSource
  expect(source?.smoothing).toBe(0.25)
  expect(source?.smoothings).toBeUndefined()
  await act(async () => editor!.undo())
  source = editor!.state.doc.nodes[id].vectorGeometry?.cornerSource
  expect(source?.radii).toEqual([12, 12, 12, 12])
  expect(source?.smoothings).toEqual([0.5, 0, 0.5, 0])
})
