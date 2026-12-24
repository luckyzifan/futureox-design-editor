// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { WorkspaceTabs } from './WorkspaceTabs'
import type { DesktopSession, WorkspaceTab } from './desktop-session'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank } from './model'

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true
Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })

let root: Root | undefined
let host: HTMLDivElement | undefined
let editor: Editor | undefined
const cleanups: (() => void)[] = []

beforeEach(() => {
  interfacePreference.reset()
  interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
  editor = new Editor(blank('Alpha'))
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root?.unmount())
  root = undefined
  host?.remove()
  host = undefined
  editor?.dispose()
  editor = undefined
  cleanups.splice(0).forEach(cleanup => cleanup())
  document.body.innerHTML = ''
  interfacePreference.reset()
  vi.restoreAllMocks()
})

function fakeSession(initialTabs: WorkspaceTab[], options: { closeResults?: boolean[]; activeId?: string; discarded?: string[]; rejectOpens?: string[]; unavailable?: string[]; busy?: boolean } = {}) {
  let tabs = [...initialTabs]
  const listeners = new Set<() => void>()
  const calls: string[] = []
  const closeResults = [...(options.closeResults ?? [])]
  const discarded = new Set(options.discarded ?? [])
  const rejectOpens = new Set(options.rejectOpens ?? [])
  const unavailable = new Set(options.unavailable ?? [])
  const notify = () => listeners.forEach(listener => listener())
  const session = {
    subscribeTabs(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    tabsSnapshot: () => tabs,
    status: { busy: options.busy ?? false },
    hasPendingWorkspaceTab: vi.fn((id: string) => options.busy === true && rejectOpens.has(id)),
    consumeUnavailableWorkspaceTab: vi.fn((id: string) => unavailable.delete(id)),
    consumeDiscardedLocalDraft: vi.fn((id: string) => discarded.delete(id)),
    requestWorkspaceTab: vi.fn(async (id: string) => {
      calls.push(`switch:${id}`)
      if (rejectOpens.has(id)) return false
      if (!tabs.some(tab => tab.id === id)) {
        tabs = [...tabs, { id, name: id, persisted: true }]
        notify()
      }
      return true
    }),
    closeWorkspaceTab: vi.fn(async (id: string) => {
      calls.push(`close:${id}`)
      const result = closeResults.length ? closeResults.shift()! : true
      if (!result) return false
      tabs = tabs.filter(tab => tab.id !== id)
      notify()
      return true
    }),
    newDocument: vi.fn(async (document: { id: string; name: string }) => {
      calls.push(`new:${document.name}`)
      tabs = [...tabs, { id: document.id, name: document.name, persisted: true }]
      notify()
      return true
    }),
    replace: vi.fn(async () => false),
    duplicateDocument: vi.fn(async () => true),
  }
  return {
    session: session as unknown as DesktopSession, calls, getTabs: () => tabs, rejectOpens,
    status: session.status,
    openTab: (tab: WorkspaceTab) => { tabs = [...tabs.filter(item => item.id !== tab.id), tab]; notify() },
  }
}

function keydown(target: EventTarget, init: KeyboardEventInit) {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init })
  target.dispatchEvent(event)
  return event
}

test('#4392 Home search input focus still allows global tab switch chords and preserves text editing keys', async () => {
  const initial: WorkspaceTab[] = [
    { id: editor!.state.doc.id, name: 'Alpha', persisted: true },
    { id: 'beta-id', name: 'Beta', persisted: true },
  ]
  const fake = fakeSession(initial)
  await act(async () => { root!.render(<WorkspaceTabs session={fake.session} activeId={initial[0].id} editor={editor} />) })
  const search = document.createElement('input')
  search.setAttribute('placeholder', '搜索设计名称')
  const home = document.createElement('div')
  home.className = 'local-home'
  home.append(search)
  document.body.append(home)
  search.focus()
  expect(document.activeElement).toBe(search)

  const cmd2 = await act(async () => keydown(search, { key: '2', code: 'Digit2', metaKey: true }))
  expect(cmd2.defaultPrevented).toBe(true)
  expect(fake.calls).toEqual(['switch:beta-id'])

  const ctrlTab = await act(async () => keydown(search, { key: 'Tab', code: 'Tab', ctrlKey: true }))
  expect(ctrlTab.defaultPrevented).toBe(true)
  expect(fake.calls).toEqual(['switch:beta-id', 'switch:beta-id'])

  const copy = await act(async () => keydown(search, { key: 'c', code: 'KeyC', metaKey: true }))
  const selectAll = await act(async () => keydown(search, { key: 'a', code: 'KeyA', metaKey: true }))
  expect(copy.defaultPrevented).toBe(false)
  expect(selectAll.defaultPrevented).toBe(false)
  expect(fake.calls).toEqual(['switch:beta-id', 'switch:beta-id'])

  // A real modal still owns these chords.
  const dialog = document.createElement('div')
  dialog.setAttribute('role', 'dialog')
  dialog.setAttribute('aria-modal', 'true')
  const modalInput = document.createElement('input')
  dialog.append(modalInput)
  document.body.append(dialog)
  modalInput.focus()
  const inModal = await act(async () => keydown(modalInput, { key: '2', code: 'Digit2', metaKey: true }))
  expect(inModal.defaultPrevented).toBe(false)
  expect(fake.calls).toEqual(['switch:beta-id', 'switch:beta-id'])
})

test('#4392 middle-click close records recently closed tabs so Cmd+Shift+T reopens them', async () => {
  const alpha = editor!.state.doc.id
  const initial: WorkspaceTab[] = [
    { id: alpha, name: 'Alpha', persisted: true },
    { id: 'beta-id', name: 'Beta', persisted: true },
  ]
  const fake = fakeSession(initial)
  await act(async () => { root!.render(<WorkspaceTabs session={fake.session} activeId={alpha} editor={editor} />) })
  const rows = () => [...document.querySelectorAll<HTMLElement>('.workspace-tab')]
  const middle = new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 })
  await act(async () => { rows()[1].dispatchEvent(middle) })
  expect(fake.calls).toContain('close:beta-id')
  expect(fake.getTabs().map(tab => tab.id)).toEqual([alpha])

  const reopen = await act(async () => keydown(window, { key: 'T', code: 'KeyT', metaKey: true, shiftKey: true }))
  expect(reopen.defaultPrevented).toBe(true)
  expect(fake.session.requestWorkspaceTab).toHaveBeenCalledWith('beta-id')
  expect(fake.getTabs().map(tab => tab.id)).toEqual([alpha, 'beta-id'])
})

test('#4392 close-all aborts on cancel and records successful closes for Cmd+Shift+T', async () => {
  const alpha = editor!.state.doc.id
  const initial: WorkspaceTab[] = [
    { id: alpha, name: 'Alpha', persisted: true },
    { id: 'beta-id', name: 'Beta', persisted: true },
    { id: 'gamma-id', name: 'Gamma', persisted: true },
  ]
  const cancelled = fakeSession(initial, { closeResults: [true, false, true] })
  await act(async () => { root!.render(<WorkspaceTabs session={cancelled.session} activeId={alpha} editor={editor} />) })
  const firstRow = () => document.querySelector<HTMLElement>('.workspace-tab')!
  await act(async () => { firstRow().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10, button: 2 })) })
  const closeAll = document.querySelector<HTMLButtonElement>('[data-menu-command="close-all-tabs"]')!
  await act(async () => { closeAll.click() })
  await act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve() })
  expect(cancelled.session.closeWorkspaceTab).toHaveBeenCalledTimes(2)
  expect(cancelled.calls.filter(call => call.startsWith('close:'))).toEqual([`close:${alpha}`, 'close:beta-id'])
  expect(cancelled.getTabs().map(tab => tab.id)).toEqual(['beta-id', 'gamma-id'])
  await act(async () => keydown(window, { key: 'T', code: 'KeyT', metaKey: true, shiftKey: true }))
  expect(cancelled.session.requestWorkspaceTab).toHaveBeenCalledWith(alpha)
})

test('#4392 close-all records every closed tab and Cmd+Shift+T restores the most recent one', async () => {
  const alpha = editor!.state.doc.id
  const initial: WorkspaceTab[] = [
    { id: alpha, name: 'Alpha', persisted: true },
    { id: 'beta-id', name: 'Beta', persisted: true },
    { id: 'gamma-id', name: 'Gamma', persisted: true },
  ]
  const fake = fakeSession(initial)
  await act(async () => { root!.render(<WorkspaceTabs session={fake.session} activeId={alpha} editor={editor} />) })
  const firstRow = () => document.querySelector<HTMLElement>('.workspace-tab')!
  await act(async () => { firstRow().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10, button: 2 })) })
  await act(async () => { document.querySelector<HTMLButtonElement>('[data-menu-command="close-all-tabs"]')!.click() })
  await act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve() })
  expect(fake.calls.filter(call => call.startsWith('close:'))).toEqual([`close:${alpha}`, 'close:beta-id', 'close:gamma-id'])
  // The fake session models the closed list, not the real session's blank fallback.
  expect(fake.getTabs().map(tab => tab.id)).toEqual([])
  for (const id of ['gamma-id', 'beta-id', alpha]) {
    await act(async () => keydown(window, { key: 'T', code: 'KeyT', metaKey: true, shiftKey: true }))
    expect(fake.session.requestWorkspaceTab).toHaveBeenLastCalledWith(id)
  }
  expect(fake.getTabs().map(tab => tab.id)).toEqual(['gamma-id', 'beta-id', alpha])
})

test('#4392 new design tab action uses session.newDocument instead of destructive replace', async () => {
  const alpha = editor!.state.doc.id
  const initial: WorkspaceTab[] = [{ id: alpha, name: 'Alpha', persisted: true }]
  const fake = fakeSession(initial)
  await act(async () => { root!.render(<WorkspaceTabs session={fake.session} activeId={alpha} editor={editor} />) })
  const add = document.querySelector<HTMLButtonElement>('.workspace-tab-new')!
  await act(async () => { add.click() })
  await act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve() })
  expect(fake.session.newDocument).toHaveBeenCalledOnce()
  expect(fake.session.replace).not.toHaveBeenCalled()
  expect(fake.calls.some(call => call.startsWith('new:'))).toBe(true)
  expect(fake.getTabs().some(tab => tab.id === alpha)).toBe(true)
})

test('#4451 discarded draft close is not remembered and earlier closed tab still reopens', async () => {
  const alpha = editor!.state.doc.id
  const initial: WorkspaceTab[] = [
    { id: alpha, name: 'Alpha', persisted: true },
    { id: 'beta-id', name: 'Beta', persisted: true },
    { id: 'draft-id', name: 'Draft', persisted: true },
  ]
  const fake = fakeSession(initial, { discarded: ['draft-id'] })
  await act(async () => { root!.render(<WorkspaceTabs session={fake.session} activeId={alpha} editor={editor} />) })
  const middle = () => new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 })
  await act(async () => { document.querySelectorAll<HTMLElement>('.workspace-tab')[1].dispatchEvent(middle()) })
  await act(async () => { await Promise.resolve() })
  await act(async () => { document.querySelectorAll<HTMLElement>('.workspace-tab')[1].dispatchEvent(middle()) })
  await act(async () => { await Promise.resolve() })
  expect(fake.getTabs().map(tab => tab.id)).toEqual([alpha])
  expect(fake.session.consumeDiscardedLocalDraft).toHaveBeenCalledWith('draft-id')
  await act(async () => keydown(window, { key: 'T', code: 'KeyT', metaKey: true, shiftKey: true }))
  expect(fake.calls.filter(call => call.startsWith('switch:'))).toEqual(['switch:beta-id'])
  expect(fake.getTabs().map(tab => tab.id)).toEqual([alpha, 'beta-id'])
})

test('#6157 non-busy reopen failure and BUSY retry keep the closed history intact', async () => {
  const alpha = editor!.state.doc.id
  const initial: WorkspaceTab[] = [
    { id: alpha, name: 'Alpha', persisted: true },
    { id: 'beta-id', name: 'Beta', persisted: true },
    { id: 'gamma-id', name: 'Gamma', persisted: true },
  ]
  const fake = fakeSession(initial, { rejectOpens: ['gamma-id'] })
  await act(async () => { root!.render(<WorkspaceTabs session={fake.session} activeId={alpha} editor={editor} />) })
  const middle = () => new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 })
  await act(async () => { document.querySelectorAll<HTMLElement>('.workspace-tab')[1].dispatchEvent(middle()) })
  await act(async () => { await Promise.resolve() })
  await act(async () => { document.querySelectorAll<HTMLElement>('.workspace-tab')[1].dispatchEvent(middle()) })
  await act(async () => { await Promise.resolve() })
  expect(fake.getTabs().map(tab => tab.id)).toEqual([alpha])
  await act(async () => keydown(window, { key: 'T', code: 'KeyT', metaKey: true, shiftKey: true }))
  await act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve() })
  expect(fake.calls.filter(call => call.startsWith('switch:'))).toEqual(['switch:gamma-id'])
  await act(async () => keydown(window, { key: 'T', code: 'KeyT', metaKey: true, shiftKey: true }))
  await act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve() })
  expect(fake.calls.filter(call => call.startsWith('switch:'))).toEqual(['switch:gamma-id', 'switch:gamma-id'])
})

test('#6157 a queued BUSY retry that opens the tab leaves earlier closed tabs reopenable', async () => {
  const alpha = editor!.state.doc.id
  const initial: WorkspaceTab[] = [
    { id: alpha, name: 'Alpha', persisted: true },
    { id: 'beta-id', name: 'Beta', persisted: true },
    { id: 'gamma-id', name: 'Gamma', persisted: true },
  ]
  const fake = fakeSession(initial, { rejectOpens: ['gamma-id'], busy: true })
  await act(async () => { root!.render(<WorkspaceTabs session={fake.session} activeId={alpha} editor={editor} />) })
  const middle = () => new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 })
  await act(async () => { document.querySelectorAll<HTMLElement>('.workspace-tab')[1].dispatchEvent(middle()) })
  await act(async () => { await Promise.resolve() })
  await act(async () => { document.querySelectorAll<HTMLElement>('.workspace-tab')[1].dispatchEvent(middle()) })
  await act(async () => { await Promise.resolve() })
  expect(fake.getTabs().map(tab => tab.id)).toEqual([alpha])
  await act(async () => keydown(window, { key: 'T', code: 'KeyT', metaKey: true, shiftKey: true }))
  await act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve() })
  expect(fake.calls.filter(call => call.startsWith('switch:'))).toEqual(['switch:gamma-id'])
  // The queued BUSY retry completes later and opens gamma without consulting this list.
  fake.rejectOpens.delete('gamma-id')
  fake.status.busy = false
  fake.openTab({ id: 'gamma-id', name: 'Gamma', persisted: true })
  await act(async () => { root!.render(<WorkspaceTabs session={fake.session} activeId="gamma-id" editor={editor} />) })
  await act(async () => keydown(window, { key: 'T', code: 'KeyT', metaKey: true, shiftKey: true }))
  await act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve() })
  expect(fake.calls.filter(call => call.startsWith('switch:'))).toEqual(['switch:gamma-id', 'switch:beta-id'])
  expect(fake.getTabs().map(tab => tab.id)).toEqual([alpha, 'gamma-id', 'beta-id'])
})

test('#4451 failed stale closed entry is popped so an earlier valid tab reopens', async () => {
  const alpha = editor!.state.doc.id
  const initial: WorkspaceTab[] = [
    { id: alpha, name: 'Alpha', persisted: true },
    { id: 'beta-id', name: 'Beta', persisted: true },
    { id: 'gamma-id', name: 'Gamma', persisted: true },
  ]
  const fake = fakeSession(initial, { rejectOpens: ['gamma-id'], unavailable: ['gamma-id'] })
  await act(async () => { root!.render(<WorkspaceTabs session={fake.session} activeId={alpha} editor={editor} />) })
  const middle = () => new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 })
  await act(async () => { document.querySelectorAll<HTMLElement>('.workspace-tab')[1].dispatchEvent(middle()) })
  await act(async () => { await Promise.resolve() })
  await act(async () => { document.querySelectorAll<HTMLElement>('.workspace-tab')[1].dispatchEvent(middle()) })
  await act(async () => { await Promise.resolve() })
  expect(fake.getTabs().map(tab => tab.id)).toEqual([alpha])
  await act(async () => keydown(window, { key: 'T', code: 'KeyT', metaKey: true, shiftKey: true }))
  await act(async () => { for (let i = 0; i < 10; i++) await Promise.resolve() })
  expect(fake.calls.filter(call => call.startsWith('switch:'))).toEqual(['switch:gamma-id', 'switch:beta-id'])
  expect(fake.getTabs().map(tab => tab.id)).toEqual([alpha, 'beta-id'])
})
