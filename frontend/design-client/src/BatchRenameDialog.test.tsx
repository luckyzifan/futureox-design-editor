// Real React/DOM input, modal, Editor transaction and WASM admission tests.
// jsdom is not evidence of real browser layout or native clipboard access.
import { installDom } from './test-dom'
import { act, StrictMode } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { Editor } from './engine'
import { blank, node } from './model'
import { BatchRenameDialog } from './BatchRenameDialog'
import { batchRenameSnapshot, closeBatchRename, lastBatchRenameFormat } from './batch-rename-session'
import { dispatchEditorCommand } from './editor-commands'
import { interfacePreference } from './interface-preference'
let root: Root, mount: HTMLDivElement, canvas: HTMLDivElement, dom: any, editor: Editor, a: string, b: string
beforeEach(async () => {
  dom = installDom(['window', 'document', 'navigator', 'HTMLElement', 'HTMLInputElement', 'Node', 'Event', 'KeyboardEvent'])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const { createRoot } = await import('react-dom/client')
  mount = document.createElement('div'); document.body.append(mount); root = createRoot(mount)
  canvas = document.createElement('div'); canvas.tabIndex = 0; canvas.dataset.testid = 'canvas'; document.body.append(canvas); canvas.focus()
  const doc = blank('Rename DOM'), first = node('rectangle'), second = node('rectangle')
  a = first.id; b = second.id; first.name = 'Item A'; second.name = 'Item B'; doc.nodes = { [a]: first, [b]: second }; doc.pages[0].children = [a, b]
  editor = new Editor(doc); editor.select([a, b])
})
afterEach(async () => {
  await act(async () => root.unmount()); closeBatchRename(editor); editor.dispose(); interfacePreference.reset(); vi.restoreAllMocks(); dom.window.close(); vi.unstubAllGlobals()
})
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!
const button = (value: string) => [...document.querySelectorAll<HTMLButtonElement>('.batch-rename-dialog button')].find(item => item.textContent === value)!
const input = (value: string) => [...document.querySelectorAll<HTMLLabelElement>('.batch-rename-dialog label')].find(item => item.firstChild?.textContent === value)!.querySelector<HTMLInputElement>('input')!
async function open(strict = false) {
  await act(async () => root.render(strict ? <StrictMode><BatchRenameDialog editor={editor} /></StrictMode> : <BatchRenameDialog editor={editor} />))
  await act(async () => dispatchEditorCommand(editor, 'rename'))
  expect(dialog()).not.toBeNull()
}
async function fill(label: string, value: string) {
  await act(async () => {
    const element = input(label)
    Object.getOwnPropertyDescriptor(dom.window.HTMLInputElement.prototype, 'value')!.set!.call(element, value)
    element.dispatchEvent(new Event('input', { bubbles: true }))
    element.dispatchEvent(new Event('change', { bubbles: true }))
  })
}
const openMore = async () => {
  const toggleBtn = document.querySelector<HTMLButtonElement>('[data-testid="batch-rename-more-toggle"]')
  if (toggleBtn && toggleBtn.getAttribute('aria-expanded') !== 'true') {
    await act(async () => toggleBtn.click())
  }
}
const openMatchOptions = async () => {
  const gear = document.querySelector<HTMLButtonElement>('[data-testid="batch-rename-match-options-toggle"]')
  if (gear && gear.getAttribute('aria-expanded') !== 'true') {
    await act(async () => gear.click())
  }
}
const toggle = (label: string) => [...document.querySelectorAll<HTMLLabelElement>('.batch-rename-dialog .batch-rename-toggle')].find(item => item.textContent === label)!.querySelector<HTMLInputElement>('input')!
function key(target: HTMLElement, value: string, options: KeyboardEventInit = {}) {
  const event = new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true, ...options }); target.dispatchEvent(event); return event
}
test('real inputs preview every rule and apply exactly one undoable Editor transaction', async () => {
  const before = editor.state.doc, version = editor.state.version
  await open(); await openMore(); await fill('前缀', 'UI/'); await fill('后缀', '!'); await fill('匹配（可选）', 'Item'); await fill('替换为', 'Card')
  await act(async () => toggle('添加连续编号').click())
  await fill('起始编号', '3'); await fill('编号步长', '2'); await fill('最少位数', '3'); await fill('编号分隔符', '-')
  expect([...dialog().querySelectorAll('tbody tr')].map(row => row.textContent)).toEqual(['Item BUI/Card B!-003', 'Item AUI/Card A!-005'])
  expect(editor.state.doc).toBe(before); expect(editor.canUndo).toBe(false)
  await act(async () => button('应用重命名').click())
  expect(dialog()).toBeNull(); expect(editor.state.doc.nodes[b].name).toBe('UI/Card B!-003'); expect(editor.state.doc.nodes[a].name).toBe('UI/Card A!-005')
  expect(editor.state.version).toBe(version + 1); expect(document.activeElement).toBe(canvas)
  editor.undo(); expect(editor.state.doc).toBe(before); expect(editor.canUndo).toBe(false)
})
test('cancel and reopen reset drafts, while Escape restores focus, inert and scroll ownership', async () => {
  const before = editor.state.doc; document.body.style.overflow = 'clip'; mount.setAttribute('inert', 'prior')
  await open(true); await openMore(); await fill('前缀', 'discard ')
  expect(document.body.style.overflow).toBe('hidden'); expect(canvas.hasAttribute('inert')).toBe(true)
  const close = document.querySelector<HTMLButtonElement>('[aria-label="关闭批量重命名"]')!
  await act(async () => { key(input('重命名为'), 'Tab', { shiftKey: true }) }); expect(document.activeElement).toBe(input('重命名为')) // prior header button remains reachable by native Tab
  close.focus(); await act(async () => { key(close, 'Tab', { shiftKey: true }) }); expect(document.activeElement).toBe(button('应用重命名'))
  await act(async () => { key(button('应用重命名'), 'Tab') }); expect(document.activeElement).toBe(close)
  canvas.focus(); expect(document.activeElement).toBe(input('重命名为'))
  await act(async () => { key(input('重命名为'), 'Escape') })
  expect(dialog()).toBeNull(); expect(editor.state.doc).toBe(before); expect(document.body.style.overflow).toBe('clip'); expect(mount.getAttribute('inert')).toBe('prior'); expect(canvas.hasAttribute('inert')).toBe(false); expect(document.activeElement).toBe(canvas)
  await act(async () => dispatchEditorCommand(editor, 'rename')); await openMore(); expect(input('前缀').value).toBe(''); expect(button('应用重命名').disabled).toBe(true)
  await act(async () => button('取消').click()); expect(editor.state.doc).toBe(before); expect(editor.canUndo).toBe(false)
})
test('selection away and back permanently invalidates the current preview and blocks submit', async () => {
  await open(); await openMore(); await fill('前缀', 'New '); const before = editor.state.doc
  await act(async () => { editor.select([a]); editor.select([a, b]) })
  expect(batchRenameSnapshot(editor)?.stale).toBe(true); expect(dialog().querySelector('[role="alert"]')?.textContent).toContain('已变化'); expect(button('应用重命名').disabled).toBe(true)
  await act(async () => dialog().querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  expect(editor.state.doc).toBe(before); expect(editor.canUndo).toBe(false)
  await act(async () => button('取消').click()); await act(async () => dispatchEditorCommand(editor, 'rename'))
  await openMore(); expect(batchRenameSnapshot(editor)?.stale).toBe(false); expect(input('前缀').value).toBe('')
})
test('invalid numbering and oversized results are shown and rejected before mutation', async () => {
  await open(); await openMore(); await fill('前缀', 'x'.repeat(200))
  expect(dialog().querySelector('[role="alert"]')?.textContent).toContain('200'); expect(button('应用重命名').disabled).toBe(true)
  await fill('前缀', 'New '); await act(async () => toggle('添加连续编号').click()); await fill('编号步长', '0')
  expect(dialog().querySelector('[role="alert"]')?.textContent).toContain('编号'); expect(button('应用重命名').disabled).toBe(true)
  await fill('编号步长', '1'); expect(button('应用重命名').disabled).toBe(false); expect(editor.canUndo).toBe(false)
})
test('repeated submit cannot create duplicate transactions and reopening reads renamed values', async () => {
  await open(); await openMore(); await fill('前缀', 'New '); const submit = button('应用重命名'), version = editor.state.version
  await act(async () => { submit.click(); submit.click() })
  expect(editor.state.version).toBe(version + 1); expect(editor.state.doc.nodes[a].name).toBe('New Item A')
  await act(async () => dispatchEditorCommand(editor, 'rename'))
  expect([...dialog().querySelectorAll('tbody td')].map(cell => cell.textContent)).toEqual(['New Item B', 'New Item B', 'New Item A', 'New Item A'])
  expect(button('应用重命名').disabled).toBe(true)
})
test('unmount dismisses pending request and leaves no inert background', async () => {
  await open(); await act(async () => root.render(null))
  expect(batchRenameSnapshot(editor)).toBeNull(); expect(document.querySelector('[aria-modal="true"]')).toBeNull(); expect(canvas.hasAttribute('inert')).toBe(false)
})
test('Sketch tokens, case toggle and regex preview fail closed, then record the last format', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  await open()
  const pickSketchToken = async (group: 'name' | 'sequence' | 'size', label: string) => {
    await act(async () => document.querySelector<HTMLButtonElement>(`[data-testid="batch-rename-chip-${group}"]`)!.click())
    const item = [...document.querySelectorAll<HTMLButtonElement>('.batch-rename-token-menu [role="menuitem"]')].find(el => el.firstElementChild?.textContent === label)!
    await act(async () => item.click())
  }
  await pickSketchToken('name', '当前名称')
  expect(input('重命名').value).toBe('%*')
  expect([...dialog().querySelectorAll('tbody td')].map(cell => cell.textContent)).toEqual(['Item B', 'Item B', 'Item A', 'Item A'])
  await pickSketchToken('sequence', '升序编号 ↑')
  expect(input('重命名').value).toBe('%*%n')
  expect([...dialog().querySelectorAll('tbody td')].map(cell => cell.textContent)).toEqual(['Item B', 'Item B1', 'Item A', 'Item A2'])
  await openMore(); await openMatchOptions()
  await fill('重命名', ''); await fill('前缀', '%nn_'); await fill('匹配', 'item'); await fill('替换为', 'Card')
  expect([...dialog().querySelectorAll('tbody tr td:nth-child(2)')].map(cell => cell.textContent)).toEqual(['01_Item B', '02_Item A'])
  await act(async () => toggle('区分大小写').click())
  expect([...dialog().querySelectorAll('tbody tr td:nth-child(2)')].map(cell => cell.textContent)).toEqual(['01_Card B', '02_Card A'])
  await fill('匹配', '(')
  await act(async () => toggle('正则表达式').click())
  expect(dialog().querySelector('[role="alert"]')?.textContent).toContain('正则表达式')
  expect(button('应用重命名').disabled).toBe(true)
  await fill('匹配', 'Item (\\w)'); await fill('替换为', 'Card $1')
  expect([...dialog().querySelectorAll('tbody tr td:nth-child(2)')].map(cell => cell.textContent)).toEqual(['01_Card B', '02_Card A'])
  await act(async () => button('应用重命名').click())
  expect(editor.state.doc.nodes[b].name).toBe('01_Card B'); expect(editor.state.doc.nodes[a].name).toBe('02_Card A')
  expect(lastBatchRenameFormat(editor)).toMatchObject({ renameTo: '', prefix: '%nn_', find: 'Item (\\w)', replace: 'Card $1', matchCase: false, useRegex: true })
})

test('#7710 Sketch sequence tokens use the inline start and a host lock blocks an open preview immediately',async()=>{
  interfacePreference.set({uiMode:'sketch'})
  await open()
  await fill('重命名','%%n')
  expect(dialog().querySelector('[data-testid=batch-rename-inline-start]')).toBeNull()
  await fill('重命名','Layer %nn')
  expect(dialog().querySelector('[data-testid=batch-rename-inline-start]')).not.toBeNull()
  expect(dialog().querySelector('input[type=number]')).toBeNull()
  await fill('起始编号','7')
  expect([...dialog().querySelectorAll('tbody tr td:nth-child(2)')].map(cell=>cell.textContent)).toEqual(['Layer 07','Layer 08'])
  const submit=button('应用重命名')
  expect(submit.disabled).toBe(false)
  const before=editor.snapshot()
  await act(async()=>{editor.setMutationRestriction('Viewer','workspace-observer')})
  expect(submit.disabled).toBe(true)
  expect(editor.snapshot()).toBe(before)
  await act(async()=>{editor.setMutationRestriction('Read-only file','file-readonly');editor.setMutationRestriction(undefined,'workspace-observer')})
  expect(submit.disabled).toBe(true)
  expect(editor.readOnlyMessage).toBe('Read-only file')
})

test('#7858 only primary pointer dismisses the rename backdrop', async () => {
  await open()
  const backdrop = dialog().parentElement!
  for (const [button, isPrimary] of [[2, true], [0, false], [0, true]] as const) {
    const event = new dom.window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, button })
    Object.defineProperty(event, 'isPrimary', { value: isPrimary })
    await act(async () => { backdrop.dispatchEvent(event) })
    expect(!!dialog()).toBe(button !== 0 || !isPrimary)
  }
})
