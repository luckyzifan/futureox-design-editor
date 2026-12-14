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
  expect(shape.vectorGeometry?.cornerSource?.smoothing).toBe(0.5)

  const reopened = validateDocument(decodeDocumentBinary(encodeDocumentBinary(editor!.state.doc)))
  expect(reopened.nodes[id].vectorGeometry?.cornerSource?.radii[0]).toBe(1e7)
  expect(reopened.nodes[id].vectorGeometry?.cornerSource?.smoothing).toBe(0.5)

  await act(async () => editor!.undo())
  expect(editor!.state.doc.nodes[id].vectorGeometry?.cornerSource?.smoothing).toBe(0)
  expect(host.querySelector('[data-testid="sketch-point-controls"]')).not.toBeNull()
  await act(async () => selectPoint())
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="切换最大圆角"]')!.click())
  expect(editor!.state.doc.nodes[id].vectorGeometry?.cornerSource?.radii[0]).toBe(0)
})
