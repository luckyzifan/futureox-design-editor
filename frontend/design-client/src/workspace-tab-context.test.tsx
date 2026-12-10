// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import React, { act } from 'react'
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
  expect([...menu.querySelectorAll('[role="menuitem"]')].map(item => item.textContent)).toEqual(['关闭', '关闭其他标签', '关闭全部标签', '重命名', '复制文档', '在访达中显示工作区目录'])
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
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '2', code: 'Digit2', metaKey: true, bubbles: true, cancelable: true }))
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
  calls = []
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true }))
  })
  expect(calls).toEqual(['switch:beta-document'])
})
