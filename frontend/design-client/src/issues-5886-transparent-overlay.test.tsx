// @vitest-environment jsdom
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { defaultColorSettings } from './color'
import { blank, node } from './model'
import { TransparentOverlay } from './TransparentOverlay'

const render = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => ({ bytes: new Uint8Array([137, 80, 78, 71]) })))
vi.mock('./kernel/client', () => ({
  KernelClient: class {
    render = render
    dispose() {}
  },
}))

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
  Object.defineProperty(globalThis, 'devicePixelRatio', { configurable: true, value: 1 })
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: () => 'blob:overlay' })
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: () => {} })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  host.remove()
  render.mockClear()
  vi.unstubAllGlobals()
})

async function renderOverlay(colorManagement?: ReturnType<typeof defaultColorSettings> | null) {
  const doc = blank('Transparent overlay color')
  if (colorManagement) doc.colorManagement = colorManagement
  const frame = node('frame', 0, 0, 100, 80)
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  await act(async () => {
    root.render(React.createElement(TransparentOverlay, {
      doc, pageId: doc.pages[0].id, id: frame.id, box: { x: 0, y: 0, width: 100, height: 80 }, zoom: 1,
    }))
  })
  await act(async () => { for (let i = 0; i < 4; i++) await Promise.resolve() })
  expect(render).toHaveBeenCalled()
  return render.mock.calls.at(-1)![1] as Record<string, unknown>
}

test('#5886 transparent overlay PNG export requests Display P3 for P3 documents', async () => {
  const options = await renderOverlay({ ...defaultColorSettings(), documentSpace: 'display-p3', compositingSpace: 'display-p3' })
  expect((options as { colorOutput?: unknown }).colorOutput).toEqual({ space: 'display-p3', toneMap: 'clip' })
})

test('#5886 transparent overlay keeps explicit sRGB for managed sRGB documents and legacy default for unmanaged ones', async () => {
  const srgb = await renderOverlay(defaultColorSettings())
  expect((srgb as { colorOutput?: unknown }).colorOutput).toEqual({ space: 'srgb', toneMap: 'clip' })
  render.mockClear()
  const unmanaged = await renderOverlay(undefined)
  expect(unmanaged).not.toHaveProperty('colorOutput')
})
