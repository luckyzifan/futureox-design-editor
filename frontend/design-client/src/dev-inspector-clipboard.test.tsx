// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { DevInspector } from './DevInspector'
import { Editor } from './engine'
import { blank, node, type DesignDocument } from './model'
import { resourceLimits } from './resource-budget'

let root: Root | undefined
let editor: Editor | undefined
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
afterEach(() => {
  act(() => root?.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  document.body.innerHTML = ''
  delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
  vi.restoreAllMocks()
})

function mount(doc: DesignDocument, selection: string[]) {
  const current = new Editor(doc)
  editor = current
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  const render = (ids: string[]) => root!.render(
    <DevInspector editor={current} document={current.state.doc} page={current.state.page} selection={ids} locale="zh-CN" syntax="css" onSyntaxChange={() => {}} />)
  act(() => { render(selection) })
  return { current, render }
}
function card(width = 320, height = 200) {
  const doc = blank('Dev inspector')
  const frame = node('frame', 0, 0, width, height)
  const text = node('text', 16, 16, 120, 24)
  text.text = 'Hello'
  frame.children = [text.id]
  doc.nodes = { [frame.id]: frame, [text.id]: text }
  doc.pages[0].children = [frame.id]
  return { doc, frame, text }
}
const pre = () => document.querySelector('pre')
const status = () => document.querySelector('[role="status"]')
const button = (label: string) => [...document.querySelectorAll('button')].find(entry => entry.textContent === label)!

test('copy CSS uses the desktop bridge clipboard before the web API', async () => {
  const writes: string[] = []
  const write = vi.fn(async (value: { text?: string }) => { writes.push(value.text ?? ''); return { status: 'ok' as const } })
  ;(window as unknown as { coreDesktop?: unknown }).coreDesktop = { version: 1, clipboard: { write } }
  const { doc, frame } = card()
  mount(doc, [frame.id])
  expect(pre()?.textContent).toContain('width:320px')
  await act(async () => button('复制 CSS').click())
  expect(write).toHaveBeenCalledTimes(1)
  expect(writes[0]).toContain('width:320px')
  expect(status()?.textContent).toBe('已复制 CSS')
})

test('copy CSS reports a failed host write and keeps the browser fallback', async () => {
  const write = vi.fn(async () => ({ status: 'error' as const, code: 'CLIPBOARD_DENIED', message: '原生剪贴板被拒绝' }))
  ;(window as unknown as { coreDesktop?: unknown }).coreDesktop = { version: 1, clipboard: { write } }
  const { doc, frame } = card()
  mount(doc, [frame.id])
  await act(async () => button('复制 CSS').click())
  expect(status()?.textContent).toBe('原生剪贴板被拒绝')
  delete (window as unknown as { coreDesktop?: unknown }).coreDesktop
  const fallback = vi.fn(async () => {})
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: fallback } })
  try {
    await act(async () => button('复制 CSS').click())
    expect(fallback).toHaveBeenCalledTimes(1)
    expect(status()?.textContent).toBe('已复制 CSS')
  } finally {
    delete (navigator as unknown as { clipboard?: unknown }).clipboard
  }
})

test('switching the selected layer refreshes the generated CSS without a manual click', () => {
  const doc = blank('Refresh')
  const first = node('rectangle', 0, 0, 120, 40)
  const second = node('rectangle', 0, 0, 240, 60)
  doc.nodes = { [first.id]: first, [second.id]: second }
  doc.pages[0].children = [first.id, second.id]
  const { render } = mount(doc, [first.id])
  expect(pre()?.textContent).toContain('width:120px')
  act(() => { render([second.id]) })
  expect(pre()?.textContent).toContain('width:240px')
  expect(pre()?.textContent).not.toContain('width:120px')
})

test('Dev Mode inspects a frame with more than 200 descendants', () => {
  const doc = blank('Large dev frame')
  const frame = node('frame', 0, 0, 400, 300)
  for (let index = 0; index < 210; index++) {
    const child = node('rectangle', index % 10 * 40, Math.floor(index / 10) * 40, 20, 20)
    frame.children.push(child.id)
    doc.nodes[child.id] = child
  }
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  mount(doc, [frame.id])
  act(() => { document.querySelector<HTMLButtonElement>('[data-testid="dev-generate-code"]')?.click() })
  expect(pre()?.textContent).toContain('width:400px')
  expect(status()?.textContent ?? '').not.toContain('maxNodes')
})

test('a selection beyond the host-derived export budget shows an explicit message instead of code', () => {
  const limit = resourceLimits().maxCodegenNodes
  const doc = blank('Over budget')
  const frame = node('frame', 0, 0, 400, 300)
  for (let index = 0; index < limit + 1; index++) {
    const child = node('rectangle', index % 10 * 40, Math.floor(index / 10) * 40, 20, 20)
    frame.children.push(child.id)
    doc.nodes[child.id] = child
  }
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  mount(doc, [frame.id])
  act(() => { document.querySelector<HTMLButtonElement>('[data-testid="dev-generate-code"]')?.click() })
  expect(pre()).toBeNull()
  expect(status()?.textContent).toContain(`maxNodes (${limit})`)
})