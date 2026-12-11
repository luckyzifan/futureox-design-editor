// Real React/jsdom with Editor; no canvas, GPU or native menu claim.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'
import { SketchWindowTools } from './SketchWindowTools'

let dom: JSDOM, root: Root, editor: Editor
let frame: ReturnType<typeof node>, child: ReturnType<typeof node>

beforeEach(async () => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLSelectElement',
    'HTMLInputElement', 'Element', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent', 'localStorage'])
    vi.stubGlobal(name, name === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[name])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1 })
  vi.stubGlobal('cancelAnimationFrame', () => {})
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const doc = blank('View menu 2439')
  frame = node('frame', 40, 40, 240, 180); frame.name = '画框'
  child = node('rectangle', 16, 22, 208, 190); child.name = 'Panel'
  doc.nodes = { [frame.id]: frame, [child.id]: child }
  frame.children = [child.id]
  doc.pages[0].children = [frame.id]
  editor = new Editor(doc)
  const mount = document.createElement('div')
  document.body.append(mount)
  root = (await import('react-dom/client')).createRoot(mount)
  const noop = () => {}
  await act(async () => {
    root.render(<SketchWindowTools editor={editor} disabled={false} onPresets={noop} onImages={noop}
      onSystems={noop} onShapeBuilder={noop} onSection={noop} onEditText={noop} />)
  })
})

afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose()
  interfacePreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
})

async function viewItems() {
  if (!document.querySelector('[role="menu"][aria-label="视图"]')) {
    await act(async () => { document.querySelector<HTMLButtonElement>('button[aria-label="视图"]')!.click() })
  }
  const menu = document.querySelector<HTMLElement>('[role="menu"][aria-label="视图"]')!
  const item = (label: string) => [...menu.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent === label)!
  return {
    fit: item('缩放至全部内容'),
    selection: item('缩放至选区'),
    actual: item('实际大小'),
  }
}

test('canvas fit and actual size stay enabled with or without a selection while selection zoom depends on it', async () => {
  await act(async () => editor.select([]))
  let items = await viewItems()
  expect(items.fit.disabled).toBe(false)
  expect(items.actual.disabled).toBe(false)
  expect(items.selection.disabled).toBe(true)

  await act(async () => editor.select([child.id]))
  items = await viewItems()
  expect(items.fit.disabled).toBe(false)
  expect(items.actual.disabled).toBe(false)
  expect(items.selection.disabled).toBe(false)

  await act(async () => editor.select([frame.id]))
  items = await viewItems()
  expect(items.fit.disabled).toBe(false)
  expect(items.actual.disabled).toBe(false)
  expect(items.selection.disabled).toBe(false)
})

test('canvas fit follows page content without changing the actual-size command', async () => {
  const empty = blank('Empty page 2439')
  await act(async () => { editor.load(empty); editor.select([]) })
  const items = await viewItems()
  expect(items.fit.disabled).toBe(true)
  expect(items.actual.disabled).toBe(false)
  expect(items.selection.disabled).toBe(true)
})