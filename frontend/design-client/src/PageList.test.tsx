// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { PageList } from './PageList'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank } from './model'
import { userPages } from './fig-document'

let dom: JSDOM, root: Root, mount: HTMLElement, editor: Editor
beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent', 'localStorage'])
    vi.stubGlobal(name, name === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[name])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  editor = new Editor(blank('Pages'))
  editor.addPage()
  editor.switchPage(userPages(editor.state.doc)[0].id)
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose()
  interfacePreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
})

async function renderPages() {
  await act(async () => { root.render(<PageList editor={editor} onRename={() => {}} />) })
  return [...document.querySelectorAll<HTMLButtonElement>('button.page')]
}
function pageKey(target: EventTarget, key: 'PageUp' | 'PageDown') {
  const event = new dom.window.KeyboardEvent('keydown', { key, code: key, bubbles: true, cancelable: true })
  target.dispatchEvent(event)
  return event
}

test('Fn↑/Fn↓ (PageUp/PageDown) switch pages while focus is in the Sketch page list', async () => {
  const pages = userPages(editor.state.doc)
  const rows = await renderPages()
  expect(rows).toHaveLength(2)
  expect(editor.state.page).toBe(pages[0].id)

  let event: Event
  await act(async () => { event = pageKey(rows[0], 'PageDown') })
  expect(event!.defaultPrevented).toBe(true)
  expect(editor.state.page).toBe(pages[1].id)

  await act(async () => { pageKey(rows[1], 'PageUp') })
  expect(editor.state.page).toBe(pages[0].id)
  expect(editor.state.page).toBe(editor.state.doc.pages[0].id)
})

test('right-clicking a page row opens the page actions at the pointer', async () => {
  const pages = userPages(editor.state.doc)
  await renderPages()
  const row = document.querySelector<HTMLElement>(`[data-layer-drop-page="${pages[1].id}"]`)!
  const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 36, clientY: 72, button: 2 })
  await act(async () => { row.dispatchEvent(event) })
  expect(event.defaultPrevented).toBe(true)
  const menu = document.querySelector<HTMLElement>('.page-menu')
  expect(menu).toBeTruthy()
  expect(menu!.style.left).toBe('36px')
  expect(menu!.style.top).toBe('72px')
  expect([...menu!.querySelectorAll('[role="menuitem"]')].map(item => item.textContent)).toEqual(['复制页面', '重命名页面', '页面上移', '页面下移', '删除页面'])
  const before = editor.state.doc
  await act(async () => { menu!.querySelectorAll<HTMLButtonElement>('button')[0].click() })
  expect(userPages(editor.state.doc)).toHaveLength(3)
  expect(editor.state.doc).not.toBe(before)
  editor.undo()
  expect(editor.state.doc).toEqual(before)
})

test('Figma layout leaves page keys to its own bindings', async () => {
  interfacePreference.set({ uiMode: 'figma' })
  const pages = userPages(editor.state.doc)
  const rows = await renderPages()
  const event = pageKey(rows[0], 'PageDown')
  await act(async () => {})
  expect(event.defaultPrevented).toBe(false)
  expect(editor.state.page).toBe(pages[0].id)
})

test('the Figma menu offers a host page link, position-aware moves and one-step move-to-top', async () => {
  interfacePreference.set({ uiMode: 'figma' })
  editor.addPage()
  const pages = userPages(editor.state.doc)
  expect(pages).toHaveLength(3)
  const link = (page: { id: string }) => `futureox-design:doc?page-id=${page.id}`
  await act(async () => { root.render(<PageList editor={editor} onRename={() => {}} pageLink={link} />) })
  const row = document.querySelector<HTMLElement>(`[data-layer-drop-page="${pages[2].id}"]`)!
  await act(async () => { row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 36, clientY: 72, button: 2 })) })
  const menu = document.querySelector<HTMLElement>('.page-menu')!
  expect([...menu.querySelectorAll('[role="menuitem"]')].map(item => item.textContent)).toEqual([
    '复制页面链接', '重命名页面', '复制页面', '页面上移', '移到顶部', '删除页面',
  ])
  expect(menu.querySelector('[data-page-menu-action="move-down"]')).toBeNull()
  const before = editor.state.doc
  await act(async () => { menu.querySelector<HTMLButtonElement>('[data-page-menu-action="move-to-top"]')!.click() })
  expect(userPages(editor.state.doc).map(page => page.id)).toEqual([pages[2].id, pages[0].id, pages[1].id])
  editor.undo()
  expect(editor.state.doc).toEqual(before)
})

test('a local-only Figma document has no page link item', async () => {
  interfacePreference.set({ uiMode: 'figma' })
  const pages = userPages(editor.state.doc)
  await act(async () => { root.render(<PageList editor={editor} onRename={() => {}} />) })
  const row = document.querySelector<HTMLElement>(`[data-layer-drop-page="${pages[1].id}"]`)!
  await act(async () => { row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 36, clientY: 72, button: 2 })) })
  expect(document.querySelector('[data-page-menu-action="copy-link"]')).toBeNull()
})

test('a single Sketch page lists Duplicate then Rename without ineffective moves or Delete', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  editor.removePage(userPages(editor.state.doc)[1].id)
  const pages = userPages(editor.state.doc)
  expect(pages).toHaveLength(1)
  await act(async () => { root.render(<PageList editor={editor} onRename={() => {}} />) })
  const row = document.querySelector<HTMLElement>(`[data-layer-drop-page="${pages[0].id}"]`)!
  await act(async () => { row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 36, clientY: 72, button: 2 })) })
  const menu = document.querySelector<HTMLElement>('.page-menu')!
  expect([...menu.querySelectorAll('[role="menuitem"]')].map(item => item.textContent)).toEqual(['复制页面', '重命名页面'])
})

test('Escape closes the page menu and returns focus to its page row', async () => {
  const pages = userPages(editor.state.doc)
  const rows = await renderPages()
  await act(async () => { rows[1].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 36, clientY: 72, button: 2 })) })
  const menu = document.querySelector<HTMLElement>('.page-menu')!
  await act(async () => { menu.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
  expect(document.querySelector('.page-menu')).toBeNull()
  expect(document.activeElement).toBe(rows[1])
  expect(editor.state.page).toBe(pages[0].id)
})