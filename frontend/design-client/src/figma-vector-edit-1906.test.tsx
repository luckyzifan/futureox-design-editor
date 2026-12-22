// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import { readFile } from 'node:fs/promises'
import { Editor } from './engine'
import { blank, node, paint } from './model'
import { PendingEditContext } from './pending-edit-context'
import { interfacePreference } from './interface-preference'
import { FigmaVectorEditToolbar } from './FigmaVectorEditToolbar'
import { FigmaVectorPointControls } from './FigmaVectorPointControls'
import { rectangleAnchorCorner, selectAllVectorAnchors, vectorEditChrome } from './figma-vector-edit'
import { beginVertexDrag, translateVertices } from './utility-tools'
import { editableNetwork } from './editable-network'
import { initializePicking } from './kernel/picking'

beforeAll(async () =>
  initializePicking({
    wasm: new Uint8Array(await readFile(new URL('../public/kernel/design_kernel_bg.wasm', import.meta.url))),
    font: new Uint8Array(await readFile(new URL('../public/fonts/NotoSansSC.ttf', import.meta.url))),
  }),
)

test('vector edit chrome stays only for tools entered from vector edit', () => {
  expect(vectorEditChrome('select', false)).toEqual({ active: false, latched: false })
  expect(vectorEditChrome('pen', false)).toEqual({ active: false, latched: false })
  const entered = vectorEditChrome('vector', false)
  expect(entered).toEqual({ active: true, latched: true })
  expect(vectorEditChrome('bend', entered.latched).active).toBe(true)
  expect(vectorEditChrome('paint-bucket', true).active).toBe(true)
  expect(vectorEditChrome('cut', true).latched).toBe(true)
  expect(vectorEditChrome('select', true)).toEqual({ active: false, latched: false })
  expect(vectorEditChrome('rectangle', true)).toEqual({ active: false, latched: false })
})

test('a sharp rectangle anchor maps to one corner radius slot', () => {
  const shape = node('rectangle', 0, 0, 120, 80)
  expect(rectangleAnchorCorner(shape, { x: 0, y: 0 })).toBe(0)
  expect(rectangleAnchorCorner(shape, { x: 120, y: 0 })).toBe(1)
  expect(rectangleAnchorCorner(shape, { x: 120, y: 80 })).toBe(2)
  expect(rectangleAnchorCorner(shape, { x: 0, y: 80 })).toBe(3)
  expect(rectangleAnchorCorner(shape, { x: 60, y: 40 })).toBeNull()
  shape.network = editableNetwork(shape)
  expect(rectangleAnchorCorner(shape, { x: 0, y: 0 })).toBeNull()
})

test('#2618 vector edit select-all targets every anchor of the edited vector, not the page', () => {
  const shape = node('vector', 0, 0, 100, 80)
  shape.network = {
    fillRule: 'evenodd',
    vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 100, y: 0 }, { id: 'c', x: 50, y: 80 }],
    edges: [{ id: 'ab', from: 'a', to: 'b' }, { id: 'bc', from: 'b', to: 'c' }, { id: 'ca', from: 'c', to: 'a' }],
  }
  expect(selectAllVectorAnchors(shape)).toEqual(['a', 'b', 'c'])
  expect(selectAllVectorAnchors(node('rectangle', 0, 0, 20, 20))).toHaveLength(4)
  expect(selectAllVectorAnchors(node('frame', 0, 0, 20, 20))).toBeNull()
  expect(selectAllVectorAnchors(undefined)).toBeNull()
})

const bootstrap = await vi.hoisted(async () => {
  // @ts-expect-error jsdom is a test-only runtime dependency.
  const { JSDOM } = await import('jsdom')
  const initial = new JSDOM('<!doctype html><html><body></body></html>')
  for (const name of ['window', 'document', 'navigator'])
    vi.stubGlobal(name, name === 'window' ? initial.window : initial.window[name])
  return initial
})
bootstrap.window.close()

let dom: any, root: Root | undefined
afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  dom?.window.close()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  interfacePreference.reset()
})

function mountDom() {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Element', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent', 'localStorage'])
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  interfacePreference.reset()
  const mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
  return mount
}

test('the vector edit toolbar shows move, pen, bend, paint bucket, and done', async () => {
  const mount = mountDom()
  const tools: string[] = []
  let done = 0
  await act(async () => {
    root!.render(<FigmaVectorEditToolbar tool="vector" locale="zh-CN" disabled={false}
      onTool={tool => tools.push(tool)} onDone={() => { done += 1 }} />)
  })
  expect(mount.querySelector('[data-testid="vector-edit-toolbar"]')).not.toBeNull()
  for (const label of ['移动', '钢笔', '弯折', '油漆桶', '完成'])
    expect(mount.querySelector(`[aria-label="${label}"]`)).not.toBeNull()
  await act(async () => mount.querySelector<HTMLButtonElement>('[data-testid="vector-edit-bend"]')!.click())
  await act(async () => mount.querySelector<HTMLButtonElement>('[data-testid="vector-edit-done"]')!.click())
  expect(tools).toEqual(['bend'])
  expect(done).toBe(1)
  await act(async () => {
    root!.render(<FigmaVectorEditToolbar tool="vector" locale="en" disabled={false} onTool={() => {}} onDone={() => {}} />)
  })
  for (const label of ['Move', 'Pen', 'Bend', 'Paint bucket', 'Done'])
    expect(mount.querySelector(`[aria-label="${label}"]`)).not.toBeNull()
})

test('selecting a rectangle anchor edits that corner radius and its handle mode', async () => {
  const shape = node('rectangle', 40, 30, 100, 80)
  const doc = blank('Vector edit')
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const editor = new Editor(doc)
  const topRight = editableNetwork(shape).vertices.find(v => v.x === shape.width && v.y === 0)?.id
  if (!topRight) throw new Error('Missing top-right rectangle vertex')
  editor.select([shape.id])
  editor.set({ tool: 'vector', editingVertex: topRight, editingVertices: [topRight] })
  const mount = mountDom()
  const render = () => root!.render(<PendingEditContext.Provider value={editor}>
    <FigmaVectorPointControls editor={editor} node={editor.state.doc.nodes[shape.id]} styleScale={1} />
  </PendingEditContext.Provider>)
  await act(async () => { render() })
  expect(mount.querySelector('[data-testid="vector-point-controls"]')).not.toBeNull()
  expect(mount.querySelector('[data-testid="vector-point-mode-straight"]')?.getAttribute('aria-pressed')).toBe('true')
  const radius = mount.querySelector<HTMLInputElement>('input[aria-label="顶点圆角"]')!
  expect(radius).not.toBeNull()
  await act(async () => {
    radius.focus()
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(radius, '12')
    radius.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => radius.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
  expect(editor.state.doc.nodes[shape.id].kind).toBe('rectangle')
  expect(editor.state.doc.nodes[shape.id].radii).toEqual([0, 12, 0, 0])
  await act(async () => { render() })
  await act(async () => mount.querySelector<HTMLButtonElement>('[data-testid="vector-point-mode-mirrored"]')!.click())
  const edited = editor.state.doc.nodes[shape.id]
  expect(edited.kind).toBe('vector')
  expect(edited.network?.curveModes?.[topRight]).toBe('mirrored')
  expect(edited.network?.edges.some(edge => edge.c1 || edge.c2)).toBe(true)
  editor.dispose()
})

test('#2618 a closed straight vector anchor exposes its radius and keeps the contour editable', async () => {
  const shape = node('vector', 40, 30, 100, 80)
  shape.fills = [paint('#ef4444')]
  shape.network = {
    fillRule: 'evenodd',
    vertices: [{ id: 'a', x: 0, y: 0 }, { id: 'b', x: 100, y: 0 }, { id: 'c', x: 50, y: 80 }],
    edges: [{ id: 'ab', from: 'a', to: 'b' }, { id: 'bc', from: 'b', to: 'c' }, { id: 'ca', from: 'c', to: 'a' }],
  }
  const doc = blank('Vector corner')
  doc.nodes[shape.id] = shape
  doc.pages[0].children = [shape.id]
  const editor = new Editor(doc)
  editor.select([shape.id])
  editor.set({ tool: 'vector', editingVertex: 'a', editingVertices: ['a'] })
  const mount = mountDom()
  await act(async () => root!.render(<PendingEditContext.Provider value={editor}>
    <FigmaVectorPointControls editor={editor} node={editor.state.doc.nodes[shape.id]} styleScale={1} />
  </PendingEditContext.Provider>))
  const radius = mount.querySelector<HTMLInputElement>('input[aria-label="顶点圆角"]')!
  expect(radius.disabled).toBe(false)
  await act(async () => {
    radius.focus()
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!.call(radius, '8')
    radius.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => radius.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
  const edited = editor.state.doc.nodes[shape.id]
  expect(edited.kind).toBe('vector')
  expect(edited.vectorGeometry?.cornerSource?.radii[0]).toBe(8)
  expect(edited.vectorGeometry?.fillRule).toBe('evenodd')
  editor.dispose()
})

test('sparse WASM drag samples match one-shot network translations at absolute positions', () => {
  const n = editableNetwork(node('ellipse', 0, 0, 120, 80))
  const before = structuredClone(n), ids = [n.vertices[0].id, n.vertices[1].id]
  const plan = beginVertexDrag(n, ids)
  try {
    for (const delta of [{x: 11, y: -5}, {x: 0.25, y: 2}, {x: 0, y: 0}]) {
      expect(plan.sample(delta)).toEqual(translateVertices(n, ids, delta))
    }
    expect(n).toEqual(before)
  } finally { plan.free() }
})
