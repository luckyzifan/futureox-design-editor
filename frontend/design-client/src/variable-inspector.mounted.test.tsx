// Real React events and Editor/WASM. No pixel or GPU claim.
// @ts-expect-error jsdom runtime dependency
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Inspector } from './Inspector'
import { Layers } from './Layers'
import { DevInspector } from './DevInspector'
import { Editor } from './engine'
import { blank, node, type DesignDocument } from './model'
import { emptySystem, setVariableMode } from './design-system'
import { PendingEditContext } from './pending-edit-context'
import { interfacePreference } from './interface-preference'
import { decodeDocumentBinary, encodeDocumentBinary } from './kernel/binfmt'

const bootstrap = await vi.hoisted(async () => {
  // @ts-expect-error jsdom runtime dependency
  const { JSDOM } = await import('jsdom')
  const dom = new JSDOM('<!doctype html><html><body></body></html>')
  for (const key of ['window', 'document', 'navigator']) vi.stubGlobal(key, key === 'window' ? dom.window : dom.window[key])
  return dom
})
bootstrap.window.close()
let dom: any, root: Root, editor: Editor
beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const key of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'Node', 'Element', 'Event', 'MouseEvent', 'KeyboardEvent'])
    vi.stubGlobal(key, key === 'window' ? dom.window : dom.window[key])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  editor = new Editor(blank('Variables'))
  const mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose()
  interfacePreference.reset()
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
const button = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent === name || item.getAttribute('aria-label') === name)!
const field = (name: string) => document.querySelector<HTMLElement>(`[aria-label="${name}"]`)!
async function show() {
  await act(async () => root.render(<PendingEditContext.Provider value={editor}><Layers editor={editor} /><Inspector editor={editor} /></PendingEditContext.Provider>))
}
async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    input.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
async function key(input: Element, keyName: string) {
  await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: keyName, bubbles: true, cancelable: true })))
}
function choose(name: string, value: string) {
  const target = field(name)
  if (target.tagName === 'SELECT') {
    const select = target as HTMLSelectElement
    act(() => { select.value = value; select.dispatchEvent(new Event('change', { bubbles: true })) })
    return
  }
  act(() => { target.click() })
  const option = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] [role="option"]')]
    .find(item => item.dataset.value === value)
  expect(option, `Missing option ${value} in ${name}`).toBeTruthy()
  act(() => { option!.click() })
}
function selectedLabel(name: string) {
  const target = field(name)
  return target.tagName === 'SELECT'
    ? (target as HTMLSelectElement).value
    : target.querySelector('.app-select-label')?.textContent
}

test('width can bind, switch, cancel and undo a number variable from the inspector', async () => {
  const frame = node('frame', 0, 0, 125, 100)
  frame.name = 'Frame 2'
  const doc = editor.state.doc
  doc.schemaVersion = 6
  doc.designSystem = emptySystem()
  doc.designSystem.collections.c = { name: 'Primitives', modes: ['Mode 1', 'Mode 2'], defaultMode: 'Mode 1' }
  doc.designSystem.activeModes.c = 'Mode 1'
  doc.designSystem.variables.other = { name: 'Gap QA', kind: 'number', collection: 'c', values: { 'Mode 1': 10, 'Mode 2': 12 } }
  doc.designSystem.variables.gap = { name: 'Gap QA 2', kind: 'number', collection: 'c', codeSyntax: { WEB: 'gapQa2' }, values: { 'Mode 1': 80, 'Mode 2': 140 } }
  doc.nodes[frame.id] = frame
  doc.pages[0].children = [frame.id]
  editor.load(JSON.parse(JSON.stringify(doc)))
  editor.select([frame.id])
  await show()
  expect(field('W')).toBeTruthy()
  await act(async () => button('应用宽度变量').click())
  const search = field('搜索宽度变量') as HTMLInputElement
  expect(document.activeElement).toBe(search)
  await key(search, 'Escape')
  expect(document.querySelector('input[aria-label="搜索宽度变量"]')).toBeNull()
  expect(document.activeElement).toBe(button('应用宽度变量'))
  expect(editor.state.doc.nodes[frame.id].bindings?.width).toBeUndefined()
  expect(editor.state.doc.nodes[frame.id].width).toBe(125)
  await act(async () => button('应用宽度变量').click())
  await type(field('搜索宽度变量') as HTMLInputElement, 'Gap QA 2')
  expect([...document.querySelectorAll<HTMLButtonElement>('[data-variable-path="width"] [role="option"]')].map(option => option.dataset.variableId)).toEqual(['gap'])
  await key(field('搜索宽度变量'), 'ArrowDown')
  await key(field('搜索宽度变量'), 'Enter')
  expect(editor.state.doc.nodes[frame.id].bindings?.width).toBe('gap')
  expect(editor.state.doc.nodes[frame.id].width).toBe(80)
  expect(button('宽度变量 Gap QA 2').textContent).toContain('Gap QA 2')
  await act(async () => editor.undo())
  expect(editor.state.doc.nodes[frame.id].width).toBe(125)
  expect(editor.state.doc.nodes[frame.id].bindings?.width).toBeUndefined()
  await act(async () => editor.redo())
  expect(editor.state.doc.nodes[frame.id].bindings?.width).toBe('gap')
  editor.change('切换模式', draft => setVariableMode(draft, 'c', 'Mode 2'))
  expect(editor.state.doc.nodes[frame.id].width).toBe(140)
  expect(editor.state.doc.nodes[frame.id].bindings?.width).toBe('gap')
  await act(async () => root.render(<DevInspector editor={editor} document={editor.state.doc} page={editor.state.page} selection={[frame.id]} locale="zh-CN" syntax="css" onSyntaxChange={() => {}} />))
  expect(document.body.textContent).toContain('gapQa2')
})

test('Figma binds text without an inspector content field and preserves the Sketch field', async () => {
  const text = node('text', 0, 0, 120, 32)
  const doc = editor.state.doc
  doc.schemaVersion = 6
  doc.designSystem = emptySystem()
  doc.designSystem.collections.c = { name: 'Primitives', modes: ['Mode 1', 'Mode 2'], defaultMode: 'Mode 1' }
  doc.designSystem.activeModes.c = 'Mode 1'
  doc.designSystem.variables.gap = { name: 'Gap QA 2', kind: 'number', collection: 'c', values: { 'Mode 1': 42.5, 'Mode 2': 73 } }
  doc.designSystem.variables.title = { name: 'Title', kind: 'string', collection: 'c', values: { 'Mode 1': 'Hello', 'Mode 2': 'Night' } }
  doc.nodes[text.id] = text
  doc.pages[0].children = [text.id]
  editor.load(JSON.parse(JSON.stringify(doc)))
  editor.select([text.id])
  const original = editor.state.doc.nodes[text.id].text
  await show()
  const contentField = () => document.querySelector('[data-property-section="typography"] textarea')
  expect(contentField()).toBeNull()
  await act(async () => button('应用文字变量').click())
  const options = [...document.querySelectorAll<HTMLButtonElement>('[data-variable-path="text"] [role="option"]')]
  expect(options.map(option => option.dataset.variableId).sort()).toEqual(['gap', 'title'])
  await type(field('搜索文字变量') as HTMLInputElement, 'Gap QA 2')
  await key(field('搜索文字变量'), 'ArrowDown')
  await key(field('搜索文字变量'), 'Enter')
  expect(editor.state.doc.nodes[text.id].bindings?.text).toBe('gap')
  expect(editor.state.doc.nodes[text.id].text).toBe('42.50')
  expect(button('文字变量 Gap QA 2')).toBeTruthy()
  expect(contentField()).toBeNull()
  choose('Primitives 图层局部模式', 'mode:Mode 2')
  expect(editor.state.doc.nodes[text.id].text).toBe('73')
  expect(editor.state.doc.nodes[text.id].bindings?.text).toBe('gap')
  await act(async () => button('解除文字变量').click())
  expect(editor.state.doc.nodes[text.id].bindings?.text).toBeUndefined()
  expect(editor.state.doc.nodes[text.id].text).toBe('73')
  await act(async () => editor.undo())
  expect(editor.state.doc.nodes[text.id].bindings?.text).toBe('gap')
  await act(async () => editor.undo())
  expect(editor.state.doc.nodes[text.id].text).toBe('42.50')
  await act(async () => editor.undo())
  expect(editor.state.doc.nodes[text.id].text).toBe(original)
  await act(async () => button('应用文字变量').click())
  await act(async () => document.querySelector<HTMLButtonElement>('[data-variable-id="title"]')!.click())
  expect(editor.state.doc.nodes[text.id].text).toBe('Hello')
  expect(editor.state.doc.nodes[text.id].bindings?.text).toBe('title')
  await act(async () => { interfacePreference.set({ uiMode: 'sketch' }) })
  expect(contentField()).not.toBeNull()
  expect(button('应用文字变量')).toBeUndefined()
})

test('appearance can switch one or many layer modes, including Auto, undo and reopen', async () => {
  const first = node('frame', 0, 0, 80, 40)
  const second = node('frame', 100, 0, 80, 40)
  first.name = 'Mode frame'
  second.name = 'Other frame'
  const doc = editor.state.doc
  doc.schemaVersion = 6
  doc.designSystem = emptySystem()
  doc.designSystem.collections.c = { name: 'Primitives', modes: ['Mode 1', 'Mode 2'], defaultMode: 'Mode 1' }
  doc.designSystem.activeModes.c = 'Mode 1'
  doc.designSystem.variables.gap = { name: 'Gap', kind: 'number', collection: 'c', values: { 'Mode 1': 8, 'Mode 2': 16 } }
  first.variableModes = { c: 'Mode 2' }
  doc.nodes[first.id] = first
  doc.nodes[second.id] = second
  doc.pages[0].children = [first.id, second.id]
  editor.load(JSON.parse(JSON.stringify(doc)))
  editor.select([first.id])
  await show()
  expect(document.querySelector(`[data-layer-id="${first.id}"] .layer-mode-badge`)?.textContent).toBe('Mode 2')
  expect(field('Primitives 图层局部模式').getAttribute('role')).toBe('combobox')
  expect(selectedLabel('Primitives 图层局部模式')).toBe('Mode 2')
  choose('Primitives 图层局部模式', 'inherit')
  expect(editor.state.doc.nodes[first.id].variableModes).toBeUndefined()
  await act(async () => editor.undo())
  expect(editor.state.doc.nodes[first.id].variableModes).toEqual({ c: 'Mode 2' })
  editor.select([first.id, second.id])
  await show()
  expect(field('Primitives 图层局部模式').getAttribute('role')).toBe('combobox')
  expect(selectedLabel('Primitives 图层局部模式')).toBe('多种模式')
  choose('Primitives 图层局部模式', 'mode:Mode 1')
  expect(editor.state.doc.nodes[first.id].variableModes).toEqual({ c: 'Mode 1' })
  expect(editor.state.doc.nodes[second.id].variableModes).toEqual({ c: 'Mode 1' })
  choose('Primitives 图层局部模式', 'inherit')
  expect(editor.state.doc.nodes[first.id].variableModes).toBeUndefined()
  expect(editor.state.doc.nodes[second.id].variableModes).toBeUndefined()
  await act(async () => editor.undo())
  const saved = decodeDocumentBinary(encodeDocumentBinary(editor.state.doc)) as DesignDocument
  expect(saved.nodes[first.id].variableModes).toEqual({ c: 'Mode 1' })
  expect(saved.nodes[second.id].variableModes).toEqual({ c: 'Mode 1' })
  const reopened = new Editor(saved)
  expect(reopened.state.doc.nodes[first.id].variableModes).toEqual({ c: 'Mode 1' })
  reopened.dispose()
})
