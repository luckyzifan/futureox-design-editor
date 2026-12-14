// Mounted React replay of the layer list for issue #3013. jsdom has no layout
// and no native selection: the test reads the input's selection range and
// replays what typing does to it (typed text replaces the selection, or lands
// at the caret). It does not run Electron.
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { DraftInput } from './DraftInput'
import { Editor } from './engine'
import { Layers } from './Layers'
import { blank, node } from './model'
import { interfacePreference } from './interface-preference'

// React DOM probes the DOM while it loads. The globals have to exist by then,
// or its input feature detection fails and focus events never reach handlers.
const bootstrap = await vi.hoisted(async () => {
  // @ts-expect-error jsdom is a test-only runtime dependency.
  const { JSDOM } = await import('jsdom')
  const dom = new JSDOM('<html><body></body></html>')
  for (const key of ['window', 'document', 'navigator'] as const) vi.stubGlobal(key, key === 'window' ? dom.window : dom.window[key])
  return dom
})
bootstrap.window.close()

let dom: JSDOM, root: Root | undefined, editor: Editor | undefined

const renameInput = () => document.querySelector<HTMLInputElement>('.layer-rename input')
const selection = (input: HTMLInputElement) => [input.selectionStart, input.selectionEnd]
const press = (element: Element, init: KeyboardEventInit) =>
  element.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }))
/** What a browser does to the value when text is typed. */
function typeInto(input: HTMLInputElement, text: string) {
  const caret = input.selectionStart ?? input.value.length
  const start = Math.min(caret, input.selectionEnd ?? caret), end = Math.max(caret, input.selectionEnd ?? caret)
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, input.value.slice(0, start) + text + input.value.slice(end))
  input.dispatchEvent(new Event('input', { bubbles: true }))
}
async function pressRename(id: string) {
  const row = document.querySelector<HTMLElement>(`[data-testid="layer-${id}"]`)!
  await act(async () => { press(row, { key: 'F2' }) })
}

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Element', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent', 'localStorage'] as const)
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1 })
  vi.stubGlobal('cancelAnimationFrame', () => {})
  interfacePreference.reset()
})
afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = undefined
  editor?.dispose()
  editor = undefined
  vi.restoreAllMocks()
  dom.window.close()
  vi.unstubAllGlobals()
})

async function mountList() {
  const doc = blank(), a = node('rectangle'), b = node('ellipse')
  a.name = '矩形'; b.name = '椭圆'
  doc.nodes = { [a.id]: a, [b.id]: b }
  doc.pages[0].children = [b.id, a.id]
  editor = new Editor(doc)
  editor.set({ selection: [a.id] })
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => { root!.render(<Layers editor={editor!} showPages={false} />) })
  return { a, b }
}

for (const [layout, locale] of [['sketch', 'zh-CN'], ['figma', 'en']] as const) {
  test(`issue #3013: F2 in a ${layout} layout selects the whole name, so typing replaces it`, async () => {
    interfacePreference.set({ uiMode: layout, locale })
    const { a } = await mountList()

    await pressRename(a.id)
    const input = renameInput()
    expect(input).not.toBeNull()
    expect(document.activeElement).toBe(input)
    expect(selection(input!)).toEqual([0, '矩形'.length])

    await act(async () => { typeInto(input!, 'ABCDEFG-1234567890') })
    expect(input!.value).toBe('ABCDEFG-1234567890')
    await act(async () => { press(input!, { key: 'Enter' }) })
    expect(editor!.state.renamingLayer).toBeNull()
    expect(editor!.state.doc.nodes[a.id].name).toBe('ABCDEFG-1234567890')
  })
}

test('issue #3013: Tab moves to the next row with that name selected too', async () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const { a, b } = await mountList()

  await pressRename(a.id)
  let input = renameInput()!
  await act(async () => { typeInto(input, 'First') })
  await act(async () => { press(input, { key: 'Tab' }) })
  expect(editor!.state.doc.nodes[a.id].name).toBe('First')
  expect(editor!.state.renamingLayer).toBe(b.id)

  input = renameInput()!
  expect(selection(input)).toEqual([0, '椭圆'.length])
  await act(async () => { typeInto(input, 'Second') })
  await act(async () => { press(input, { key: 'Enter' }) })
  expect(editor!.state.doc.nodes[b.id].name).toBe('Second')
})

test('issue #3013: the name is selected on mount, after focus, without a focus event', async () => {
  // A window that has no focus never dispatches focus events, so the selection
  // must not depend on one. It is taken once the input is the active element.
  const seen: boolean[] = []
  const select = HTMLInputElement.prototype.select
  const spy = vi.spyOn(HTMLInputElement.prototype, 'select').mockImplementation(function (this: HTMLInputElement) {
    seen.push(document.activeElement === this)
    return select.call(this)
  })
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => { root!.render(<DraftInput autoFocus selectOnMount value="矩形" onCommit={() => {}} />) })
  const input = host.querySelector('input')!
  expect(seen).toEqual([true])
  expect(spy.mock.instances).toEqual([input])
  expect(selection(input)).toEqual([0, '矩形'.length])
})
