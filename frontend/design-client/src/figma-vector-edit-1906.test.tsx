// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, node } from './model'
import { PendingEditContext } from './pending-edit-context'
import { interfacePreference } from './interface-preference'
import { FigmaVectorEditToolbar } from './FigmaVectorEditToolbar'
import { FigmaVectorPointControls } from './FigmaVectorPointControls'
import { rectangleAnchorCorner, vectorEditChrome } from './figma-vector-edit'
import { editableNetwork } from './editable-network'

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
  const topRight = editableNetwork(shape).vertices[0].id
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
