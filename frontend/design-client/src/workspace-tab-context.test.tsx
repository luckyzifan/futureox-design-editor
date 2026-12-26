// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { WorkspaceTabs } from './WorkspaceTabs'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import type { DesktopSession, WorkspaceTab } from './desktop-session'
import { blank } from './model'

let dom: JSDOM, root: Root, mount: HTMLElement, editor: Editor
let tabs: WorkspaceTab[]
let calls: string[]
const listeners = new Set<() => void>()
beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent', 'localStorage'])
    vi.stubGlobal(name, name === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[name])
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  editor = new Editor(blank('Alpha'))
  tabs = [
    { id: editor.state.doc.id, name: 'Alpha', persisted: true },
    { id: 'beta-document', name: 'Beta', persisted: true },
  ]
  calls = []
  listeners.clear()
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

function session(): DesktopSession {
  return {
    subscribeTabs(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    tabsSnapshot: () => tabs,
    async requestWorkspaceTab(id: string) {
      calls.push(`switch:${id}`)
      return true
    },
    async closeWorkspaceTab(id: string) {
      calls.push(`close:${id}`)
      tabs = tabs.filter(tab => tab.id !== id)
      listeners.forEach(listener => listener())
      return true
    },
    async duplicateDocument() {
      calls.push('duplicate')
      return true
    },
    async replace() { return false },
  } as unknown as DesktopSession
}

async function renderTabs(sidebar = false) {
  await act(async () => { root.render(<WorkspaceTabs session={session()} activeId={editor.state.doc.id} editor={editor} sidebar={sidebar} />) })
}

test('Figma document tabs rename, reorder by drag, switch with Ctrl+Tab and ⌘1–⌘9, and open a tab menu', async () => {
  await renderTabs(false)
  const rows = () => [...document.querySelectorAll<HTMLElement>('.workspace-tab')]
  expect(rows()[0].getAttribute('draggable')).toBe('true')
  await act(async () => { rows()[0].querySelector<HTMLButtonElement>('[role="tab"]')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })) })
  expect(document.querySelector('input[aria-label="文档名称"]')).toBeTruthy()

  await act(async () => { root.render(<WorkspaceTabs session={session()} activeId={editor.state.doc.id} editor={editor} />) })
  const menuEvent = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 24, clientY: 18, button: 2 })
  await act(async () => { rows()[1].dispatchEvent(menuEvent) })
  expect(menuEvent.defaultPrevented).toBe(true)
  const menu = document.querySelector<HTMLElement>('.document-tab-menu')!
  expect([...menu.querySelectorAll('[role="menuitem"]')].map(item => item.textContent)).toEqual(['关闭', '关闭其他标签', '关闭右侧标签', '关闭全部标签', '重命名', '复制文档', '在访达中显示工作区目录'])
  expect(menu.querySelector<HTMLButtonElement>('[data-menu-command="reveal-workspace"]')!.disabled).toBe(true)
  await act(async () => { menu.querySelector<HTMLButtonElement>('[data-menu-command="close-other-tabs"]')!.click() })
  expect(calls).toContain(`close:${editor.state.doc.id}`)
  expect(tabs.map(tab => tab.id)).toEqual(['beta-document'])

  tabs = [
    { id: editor.state.doc.id, name: 'Alpha', persisted: true },
    { id: 'beta-document', name: 'Beta', persisted: true },
  ]
  calls = []
  await act(async () => { root.render(<WorkspaceTabs session={session()} activeId={editor.state.doc.id} editor={editor} />) })
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', ctrlKey: true, bubbles: true, cancelable: true }))
  })
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '2', code: 'Digit2', metaKey: true, bubbles: true, cancelable: true }))
  })
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '1', code: 'Digit1', metaKey: true, bubbles: true, cancelable: true }))
  })
  expect(calls).toEqual([`switch:beta-document`, 'switch:beta-document', `switch:${editor.state.doc.id}`])

  // Mouse middle-click closes the pressed tab without switching to it first.
  tabs = [
    { id: editor.state.doc.id, name: 'Alpha', persisted: true },
    { id: 'beta-document', name: 'Beta', persisted: true },
  ]
  calls = []
  await act(async () => { root.render(<WorkspaceTabs session={session()} activeId={editor.state.doc.id} editor={editor} />) })
  const middle = new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 })
  await act(async () => { rows()[1].dispatchEvent(middle) })
  expect(middle.defaultPrevented).toBe(true)
  expect(calls).toEqual(['close:beta-document'])
  expect(tabs.map(tab => tab.id)).toEqual([editor.state.doc.id])

  // New-design chooser routes still switch tabs with keyboard chords.
  document.body.insertAdjacentHTML('beforeend', '<div class="home-route-active"></div>')
  tabs = [
    { id: editor.state.doc.id, name: 'Alpha', persisted: true },
    { id: 'beta-document', name: 'Beta', persisted: true },
  ]
  calls = []
  await act(async () => { root.render(<WorkspaceTabs session={session()} activeId={editor.state.doc.id} editor={editor} />) })
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '2', code: 'Digit2', metaKey: true, bubbles: true, cancelable: true }))
  })
  expect(calls).toEqual(['switch:beta-document'])
})

test('Sketch document rows use the same tab menu and keep Ctrl+Tab', async () => {
  interfacePreference.set({ uiMode: 'sketch' })
  await renderTabs(true)
  const row = document.querySelector<HTMLElement>('.workspace-tab')!
  await act(async () => { row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 12, clientY: 40, button: 2 })) })
  expect(document.querySelector('.document-tab-menu [data-menu-command="duplicate-document"]')).toBeTruthy()
  // The sketch document list is not a tab strip.
  expect(document.querySelector('.document-tab-menu [data-menu-command="close-other-tabs"]')!.textContent).toBe('关闭其他文档')
  calls = []
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))
  })
  expect(calls).toEqual(['switch:beta-document'])
})

test('a tab opened from disk offers revert and source reveal without exposing a path', async () => {
  const fake = session() as DesktopSession & { revealSource: (id: string) => Promise<boolean>; revert: () => Promise<boolean> }
  const revealSource = vi.fn(async () => true)
  const revert = vi.fn(async () => true)
  Object.assign(fake, { revealSource, revert, sourceNameFor: (id: string) => id === tabs[0].id ? 'Disk.fd' : undefined })
  await act(async () => { root.render(<WorkspaceTabs session={fake} activeId={tabs[0].id} editor={editor} />) })
  const rows = () => [...document.querySelectorAll<HTMLElement>('.workspace-tab')]
  await act(async () => { rows()[0].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20, button: 2 })) })
  const menu = document.querySelector<HTMLElement>('.document-tab-menu')!
  expect([...menu.querySelectorAll('[role="menuitem"]')].map(item => item.textContent)).toEqual(
    ['关闭', '关闭其他标签', '关闭右侧标签', '关闭全部标签', '重命名', '复制文档', '恢复到上次保存的版本', '在访达中显示源文件', '在访达中显示工作区目录'])
  await act(async () => { menu.querySelector<HTMLButtonElement>('[data-menu-command="revert-source"]')!.click() })
  expect(revert).toHaveBeenCalledTimes(1)
  // The unbound tab keeps only the workspace library actions.
  await act(async () => { rows()[1].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20, button: 2 })) })
  const other = document.querySelector<HTMLElement>('.document-tab-menu')!
  expect(other.querySelector('[data-menu-command="revert-source"]')).toBeNull()
  expect(other.querySelector('[data-menu-command="reveal-source"]')).toBeNull()
  await act(async () => { rows()[0].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20, button: 2 })) })
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-menu-command="reveal-source"]')!.click() })
  expect(revealSource).toHaveBeenCalledWith(tabs[0].id)
})


test('#4862 close all tabs includes the right-clicked tab and is enabled with a single tab', async () => {
  tabs = [
    { id: editor.state.doc.id, name: 'Alpha', persisted: true },
    { id: 'beta-document', name: 'Beta', persisted: true },
    { id: 'gamma-document', name: 'Gamma', persisted: true },
  ]
  calls = []
  await renderTabs(false)
  const rows = () => [...document.querySelectorAll<HTMLElement>('.workspace-tab')]
  await act(async () => { rows()[1].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20, button: 2 })) })
  const closeAll = document.querySelector<HTMLButtonElement>('[data-menu-command="close-all-tabs"]')!
  expect(closeAll.disabled).toBe(false)
  await act(async () => { closeAll.click() })
  await act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve() })
  expect(calls).toEqual([`close:${editor.state.doc.id}`, 'close:beta-document', 'close:gamma-document'])
  expect(tabs).toEqual([])

  tabs = [{ id: editor.state.doc.id, name: 'Alpha', persisted: true }]
  calls = []
  await act(async () => { root.render(<WorkspaceTabs session={session()} activeId={editor.state.doc.id} editor={editor} />) })
  await act(async () => { rows()[0].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20, button: 2 })) })
  const singleCloseAll = document.querySelector<HTMLButtonElement>('[data-menu-command="close-all-tabs"]')!
  expect(singleCloseAll.disabled).toBe(false)
  await act(async () => { singleCloseAll.click() })
  await act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve() })
  expect(calls).toEqual([`close:${editor.state.doc.id}`])
  expect(tabs).toEqual([])
})

test('#4862 source reveal error names the platform file manager instead of hardcoding Finder', async () => {
  const notify = vi.spyOn(editor, 'notify').mockImplementation(() => {})
  for (const [platform, expected] of [['MacIntel', '无法在访达中显示源文件'], ['Win32', '无法在文件资源管理器中显示源文件'], ['Linux x86_64', '无法在文件管理器中显示源文件']] as const) {
    Object.defineProperty(navigator, 'platform', { configurable: true, value: platform })
    tabs = [{ id: editor.state.doc.id, name: 'Alpha', persisted: true }]
    const fake = session() as DesktopSession & { revealSource: (id: string) => Promise<boolean>; sourceNameFor: (id: string) => string | undefined }
    Object.assign(fake, { revealSource: vi.fn(async () => false), sourceNameFor: () => 'Disk.fd' })
    await act(async () => { root.render(<WorkspaceTabs session={fake} activeId={tabs[0].id} editor={editor} />) })
    await act(async () => { document.querySelector<HTMLElement>('.workspace-tab')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20, button: 2 })) })
    await act(async () => { document.querySelector<HTMLButtonElement>('[data-menu-command="reveal-source"]')!.click() })
    await act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve() })
    expect(notify).toHaveBeenLastCalledWith(expected)
  }
})

test('desktop Ctrl+Tab enters the tab strip from Home and cycles a single document with its chooser', async () => {
  tabs = tabs.slice(0, 1)
  const host = session()
  const select = vi.fn()
  const resume = vi.fn()
  const render = async (home: boolean, selected: boolean) => {
    await act(async () => root.render(<WorkspaceTabs session={host} activeId={editor.state.doc.id} titleBar
      homeSelected={home} newDocumentTab={{ selected, select, close: vi.fn() }} onActivateDocument={resume} />))
  }
  const cycle = async (shiftKey = false) => {
    const event = new KeyboardEvent('keydown', { key: 'Tab', ctrlKey: true, shiftKey, bubbles: true, cancelable: true })
    await act(async () => { window.dispatchEvent(event) })
    expect(event.defaultPrevented).toBe(true)
  }
  await render(true, false)
  expect(mount.querySelector('[role="tab"][aria-selected="true"]')).toBeNull()
  await cycle()
  expect(resume).toHaveBeenCalledTimes(1)
  await render(false, false)
  await cycle()
  expect(select).toHaveBeenCalledTimes(1)
  await render(false, true)
  await cycle(true)
  expect(resume).toHaveBeenCalledTimes(2)
})
