// Real React/DOM input, modal, Editor transaction and WASM admission tests.
// jsdom is not evidence of real browser layout or native Electron rendering.
import { installDom, installTestGlobals } from './test-dom'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { BatchRenameDialog } from './BatchRenameDialog'
import { batchRenameSnapshot, closeBatchRename } from './batch-rename-session'
import { planBatchRename } from './batch-rename'
import { dispatchEditorCommand } from './editor-commands'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank, node } from './model'
let root: Root, mount: HTMLDivElement, dom: any, editor: Editor, groupId: string, a: string, b: string, other: string
beforeEach(async () => {
  dom = installDom(['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Node', 'Event', 'KeyboardEvent'])
  installTestGlobals({ IS_REACT_ACT_ENVIRONMENT: true })
  const { createRoot } = await import('react-dom/client')
  mount = document.createElement('div'); document.body.append(mount); root = createRoot(mount)
  const canvas = document.createElement('div'); canvas.tabIndex = 0; canvas.dataset.testid = 'canvas'; document.body.append(canvas); canvas.focus()
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const doc = blank('Rename 6035'), group = node('group'), first = node('rectangle'), second = node('rectangle'), unrelated = node('ellipse')
  group.name = 'Group'; first.name = 'Item A'; second.name = 'Item B'; unrelated.name = 'Other'
  group.children = [first.id, second.id]
  doc.nodes = { [group.id]: group, [first.id]: first, [second.id]: second, [unrelated.id]: unrelated }
  doc.pages[0].children = [group.id, unrelated.id]
  groupId = group.id; a = first.id; b = second.id; other = unrelated.id
  editor = new Editor(doc)
})
afterEach(async () => {
  await act(async () => root.unmount()); closeBatchRename(editor); editor.dispose(); interfacePreference.reset(); vi.restoreAllMocks(); dom.window.close(); vi.unstubAllGlobals()
})
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!
const input = (value: string) => [...document.querySelectorAll<HTMLLabelElement>('.batch-rename-dialog label')].find(item => item.firstChild?.textContent === value)!.querySelector<HTMLInputElement>('input')!
const button = (value: string) => [...document.querySelectorAll<HTMLButtonElement>('.batch-rename-dialog button')].find(item => item.textContent === value)!
async function fill(label: string, value: string) {
  await act(async () => {
    const element = input(label)
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(element, value)
    element.dispatchEvent(new Event('input', { bubbles: true }))
    element.dispatchEvent(new Event('change', { bubbles: true }))
  })
}
async function openRename() {
  await act(async () => root.render(<BatchRenameDialog editor={editor} />))
  await act(async () => dispatchEditorCommand(editor, 'rename'))
  expect(dialog()).not.toBeNull()
}
async function openMore() {
  const toggleBtn = document.querySelector<HTMLButtonElement>('[data-testid="batch-rename-more-toggle"]')
  if (toggleBtn && toggleBtn.getAttribute('aria-expanded') !== 'true') {
    await act(async () => toggleBtn.click())
  }
}
test('Rename All with an empty selection targets the whole page and filters by current names', async () => {
  editor.select([])
  await act(async () => root.render(<BatchRenameDialog editor={editor} />))
  await act(async () => dispatchEditorCommand(editor, 'rename-all'))
  const session = batchRenameSnapshot(editor)!
  expect(session.scope).toBe('page')
  expect(new Set(session.selection)).toEqual(new Set([groupId, a, b, other]))
  expect(input('筛选')).not.toBeNull()
  expect([...dialog().querySelectorAll('tbody td:first-child')].map(cell => cell.textContent)).toEqual(['Other', 'Group', 'Item B', 'Item A'])
  await fill('筛选', 'item')
  expect([...dialog().querySelectorAll('tbody tr')].map(row => row.textContent)).toEqual(['Item BItem B', 'Item AItem A'])
  await openMore()
  await fill('前缀', 'Renamed ')
  expect([...dialog().querySelectorAll('tbody td:nth-child(2)')].map(cell => cell.textContent)).toEqual(['Renamed Item B', 'Renamed Item A'])
  const before = editor.state.doc
  await act(async () => button('应用重命名').click())
  expect(editor.state.doc.nodes[b].name).toBe('Renamed Item B')
  expect(editor.state.doc.nodes[a].name).toBe('Renamed Item A')
  expect(editor.state.doc.nodes[other].name).toBe('Other')
  expect(editor.state.selection).toEqual([])
  editor.undo()
  expect(editor.state.doc).toBe(before)
})
test('Sketch rename tokens and options support case conversion, alphabetical sequence, reverse and drag reorder', async () => {
  editor.select([a, b])
  expect(planBatchRename(editor.state.doc, editor.state.page, [a, b], { renameTo: '%*u%' }).entries.map(entry => entry.to)).toEqual(['ITEM B', 'ITEM A'])
  expect(planBatchRename(editor.state.doc, editor.state.page, [a, b], { renameTo: '%*l%' }).entries.map(entry => entry.to)).toEqual(['item b', 'item a'])
  expect(planBatchRename(editor.state.doc, editor.state.page, [a, b], { renameTo: 'Card', caseTransform: 'uppercase' }).entries.map(entry => entry.to)).toEqual(['CARD', 'CARD'])
  expect(planBatchRename(editor.state.doc, editor.state.page, [a, b], { renameTo: 'Card ', alphabetical: { direction: 'asc', uppercase: true, separator: '' } }).entries.map(entry => entry.to)).toEqual(['Card A', 'Card B'])
  expect(planBatchRename(editor.state.doc, editor.state.page, [a, b], { renameTo: 'Card ', alphabetical: { direction: 'desc', uppercase: true, separator: '' } }).entries.map(entry => entry.to)).toEqual(['Card B', 'Card A'])
  expect(planBatchRename(editor.state.doc, editor.state.page, [a, b], { renameTo: '%A-%a-%Z-%z' }).entries.map(entry => entry.to)).toEqual(['A-a-B-b', 'B-b-A-a'])
  await openRename()
  await fill('重命名', '%A')
  expect([...dialog().querySelectorAll('tbody tr')].map(row => row.textContent)).toEqual(['Item BA', 'Item AB'])
  await act(async () => document.querySelector<HTMLButtonElement>('[data-testid="batch-rename-reverse"]')!.click())
  expect([...dialog().querySelectorAll('tbody tr')].map(row => row.textContent)).toEqual(['Item AA', 'Item BB'])
  const rows = [...dialog().querySelectorAll<HTMLTableRowElement>('tbody tr')]
  await act(async () => {
    rows[0].dispatchEvent(new Event('dragstart', { bubbles: true }))
    rows[1].dispatchEvent(new Event('dragover', { bubbles: true, cancelable: true }))
    rows[1].dispatchEvent(new Event('drop', { bubbles: true, cancelable: true }))
  })
  expect([...dialog().querySelectorAll('tbody tr')].map(row => row.textContent)).toEqual(['Item BA', 'Item AB'])
})
test('placeholder buttons insert at the caret position', async () => {
  editor.select([a, b])
  await openRename()
  await fill('重命名', 'AB')
  const rename = input('重命名')
  await act(async () => {
    rename.focus()
    rename.setSelectionRange(1, 1)
    document.querySelector<HTMLButtonElement>('[data-testid="batch-rename-chip-name"]')!.click()
  })
  await act(async () => {
    const token = [...document.querySelectorAll<HTMLButtonElement>('.batch-rename-token-menu [role="menuitem"]')].find(item => item.firstElementChild?.textContent === '当前名称')!
    token.click()
  })
  expect(input('重命名').value).toBe('A%*B')
})
test('Sketch default-name copies increment from siblings while custom names keep the backup suffix', () => {
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const doc = blank('Default copy names')
  const frame = node('frame'); frame.name = 'Frame 1'
  const group = node('group'); group.name = 'Group'
  const rect = node('rectangle'); rect.name = 'Rectangle'
  const oval = node('ellipse'); oval.name = 'Oval 3'
  const oval5 = node('ellipse'); oval5.name = 'Oval 5'
  const custom = node('rectangle'); custom.name = 'Hero'
  doc.nodes = { [frame.id]: frame, [group.id]: group, [rect.id]: rect, [oval.id]: oval, [oval5.id]: oval5, [custom.id]: custom }
  doc.pages[0].children = [frame.id, group.id, rect.id, oval.id, oval5.id, custom.id]
  const instance = new Editor(doc)
  try {
    const ids = [frame.id, group.id, rect.id, oval.id, custom.id]
    instance.select(ids)
    instance.duplicate()
    const copies = instance.state.selection.map(id => instance.state.doc.nodes[id].name)
    expect(copies).toEqual(['Frame 2', 'Group 2', 'Rectangle 2', 'Oval 6', 'Hero备份'])
  } finally { instance.dispose() }
})

test('Sketch dialog exposes case conversion and alphabetical direction controls', async () => {
  editor.select([a, b])
  await openRename()
  await openMore()
  const caseSelect = document.querySelector<HTMLButtonElement>('.batch-rename-dialog button[role="combobox"][aria-label="大小写转换"]')!
  expect(caseSelect).not.toBeNull()
  await act(async () => caseSelect.click())
  const uppercase = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(option => option.textContent === '大写')!
  await act(async () => uppercase.click())
  expect([...dialog().querySelectorAll('tbody td:nth-child(2)')].map(cell => cell.textContent)).toEqual(['ITEM B', 'ITEM A'])
  await fill('重命名', 'Card')
  const letterToggle = [...document.querySelectorAll<HTMLLabelElement>('.batch-rename-dialog .batch-rename-toggle')].find(label => label.textContent === '字母序列')!.querySelector<HTMLInputElement>('input')!
  await act(async () => letterToggle.click())
  expect([...dialog().querySelectorAll('tbody tr td:nth-child(2)')].map(cell => cell.textContent)).toEqual(['CARD A', 'CARD B'])
  const direction = document.querySelector<HTMLButtonElement>('.batch-rename-dialog button[role="combobox"][aria-label="字母方向"]')!
  await act(async () => direction.click())
  const descending = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(option => option.textContent === 'Z–A')!
  await act(async () => descending.click())
  expect([...dialog().querySelectorAll('tbody tr td:nth-child(2)')].map(cell => cell.textContent)).toEqual(['CARD B', 'CARD A'])
})
