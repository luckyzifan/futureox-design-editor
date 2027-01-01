// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { LocalWindowControl, useLocalWindows } from './LocalWindows'
import type { DesktopBridge, LocalPeer } from './desktop'
import type { DesktopSession } from './desktop-session'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import { blank } from './model'
import { localLinkStatus, stripInternalErrorPrefix } from './professional-dialog-messages'

const STORAGE_FULL_ZH =
  '本机文档库空间不足，这次没有写入。当前画布已保留。请清理空间后重试，必要时重开文档库以恢复上一份已提交版本。'

let dom: JSDOM
let mount: HTMLDivElement
let root: Root
let editor: Editor

function Harness({
  editorInstance,
  session,
}: {
  editorInstance: Editor
  session: DesktopSession
}) {
  const live = useLocalWindows(editorInstance, session, true)
  return <LocalWindowControl editor={editorInstance} session={session} live={live} />
}

beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement',
    'Element', 'Node', 'Event', 'MouseEvent', 'PointerEvent', 'KeyboardEvent', 'localStorage',
  ]) {
    const value = name === 'window' ? dom.window : (dom.window as unknown as Record<string, unknown>)[name]
    if (value !== undefined) vi.stubGlobal(name, value)
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  interfacePreference.reset()
  editor = new Editor(blank('Quota test'))
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})

afterEach(async () => {
  await act(async () => { root.unmount() })
  editor.dispose()
  interfacePreference.reset()
  dom.window.close()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

test('localLinkStatus strips internal Error: and 本机联动： prefixes and translates storage quota guidance (#2311)', () => {
  expect(stripInternalErrorPrefix(`本机联动：Error: ${STORAGE_FULL_ZH}`)).toBe(STORAGE_FULL_ZH)
  expect(stripInternalErrorPrefix(`Local windows: Error: ${STORAGE_FULL_ZH}`)).toBe(STORAGE_FULL_ZH)

  const zh = localLinkStatus(`Error: ${STORAGE_FULL_ZH}`, 'zh-CN')
  expect(zh).toBe(STORAGE_FULL_ZH)
  expect(zh).not.toContain('Error:')
  expect(zh).not.toContain('本机联动')

  const en = localLinkStatus(`Error: ${STORAGE_FULL_ZH}`, 'en')
  expect(en).toContain('Local design library storage is full')
  expect(en).not.toContain('Error:')
  expect(en).not.toContain('Local windows:')
  expect(en).not.toMatch(/[\u4e00-\u9fff]/)
})

test('single-window session hides background quota/sync alert next to 本机窗口 (#2311)', async () => {
  const observe = vi.fn(async () => ({
    status: 'error' as const,
    code: 'WORKSPACE_STORAGE_FULL',
    message: STORAGE_FULL_ZH,
  }))
  const openWindow = vi.fn(async () => ({ status: 'ok' as const, windowId: 'win-2' }))
  ;(window as unknown as { coreDesktop?: DesktopBridge }).coreDesktop = {
    version: 1,
    live: { initial: vi.fn(), observe, openWindow },
  } as unknown as DesktopBridge
  const session = {
    status: { busy: false },
    save: vi.fn(async () => true),
    refreshLocalHead: vi.fn(async () => false),
  } as unknown as DesktopSession

  await act(async () => {
    root.render(<Harness editorInstance={editor} session={session} />)
    await Promise.resolve()
    await Promise.resolve()
  })

  expect(observe).toHaveBeenCalledTimes(1)
  expect(mount.querySelector('[role="alert"]')).toBeNull()
})

test('multi-window session displays clean localized quota alert without Error: or 本机联动： prefixes (#2311)', async () => {
  vi.useFakeTimers()
  const peer: LocalPeer = {
    id: 'peer-2',
    name: '本机窗口 1234',
    documentId: editor.state.doc.id,
    pageId: editor.state.page,
    view: [0, 0, 1],
    cursor: null,
    selection: [],
  }
  const observe = vi
    .fn()
    .mockResolvedValueOnce({ status: 'ok', viewHash: 'h1', peers: [peer], documents: [] })
    .mockResolvedValue({ status: 'error', code: 'WORKSPACE_STORAGE_FULL', message: STORAGE_FULL_ZH })
  ;(window as unknown as { coreDesktop?: DesktopBridge }).coreDesktop = {
    version: 1,
    live: { initial: vi.fn(), observe, openWindow: vi.fn() },
  } as unknown as DesktopBridge
  const session = {
    status: { busy: false },
    save: vi.fn(async () => true),
    refreshLocalHead: vi.fn(async () => false),
  } as unknown as DesktopSession

  await act(async () => {
    interfacePreference.set({ locale: 'zh-CN', uiMode: 'figma' })
    root.render(<Harness editorInstance={editor} session={session} />)
    await Promise.resolve()
    await Promise.resolve()
  })
  expect(mount.querySelector('[role="alert"]')).toBeNull()

  await act(async () => {
    await vi.advanceTimersByTimeAsync(3100)
  })
  const zhAlert = mount.querySelector('[role="alert"]')
  expect(zhAlert).not.toBeNull()
  expect(zhAlert?.textContent).toBe(STORAGE_FULL_ZH)
  expect(zhAlert?.textContent).not.toContain('本机联动')
  expect(zhAlert?.textContent).not.toContain('Error:')
  expect(zhAlert?.getAttribute('title')).toBe(STORAGE_FULL_ZH)

  await act(async () => {
    interfacePreference.set({ locale: 'en', uiMode: 'figma' })
  })
  const enAlert = mount.querySelector('[role="alert"]')
  expect(enAlert?.textContent).toContain('Local design library storage is full')
  expect(enAlert?.textContent).not.toContain('Error:')
  expect(enAlert?.textContent).not.toContain('Local windows:')
  expect(enAlert?.textContent).not.toMatch(/[\u4e00-\u9fff]/)
})

test('#5975 new-window control disables itself in peer windows and forwards the source binding for .fd designs', async () => {
  const observe = vi.fn(async () => ({ status: 'ok' as const, viewHash: 'vh', peers: [], documents: [] }))
  const openWindow = vi.fn(async () => ({ status: 'ok' as const, windowId: 'win-2' }))
  ;(window as unknown as { coreDesktop?: DesktopBridge }).coreDesktop = {
    version: 1,
    live: { initial: vi.fn(), observe, openWindow },
  } as unknown as DesktopBridge
  const sourceRef = { handle: '10000000-0000-4000-8000-000000000001', dirty: false, externalChanged: false }
  const parentSession = {
    canOpenWindow: true,
    status: { busy: false },
    save: vi.fn(async () => true),
    workspaceSourceForTransfer: vi.fn(() => sourceRef),
    refreshLocalHead: vi.fn(async () => false),
  } as unknown as DesktopSession
  await act(async () => { root.render(<Harness editorInstance={editor} session={parentSession} />) })
  await act(async () => { await Promise.resolve(); await Promise.resolve() })
  const trigger = mount.querySelector<HTMLButtonElement>('.local-window-control > button')!
  await act(async () => { trigger.click() })
  const primary = [...document.querySelectorAll<HTMLButtonElement>('.local-window-popover button')]
    .find(button => button.textContent?.includes('在新窗口打开此设计'))!
  expect(primary.disabled).toBe(false)
  await act(async () => { primary.click(); await Promise.resolve() })
  expect(openWindow).toHaveBeenCalledWith({ id: editor.state.doc.id, source: sourceRef })

  await act(async () => { root.unmount() })
  root = createRoot(mount)
  const childSession = {
    canOpenWindow: false,
    status: { busy: false },
    save: vi.fn(async () => true),
    workspaceSourceForTransfer: vi.fn(() => undefined),
    refreshLocalHead: vi.fn(async () => false),
  } as unknown as DesktopSession
  openWindow.mockClear()
  await act(async () => { root.render(<Harness editorInstance={editor} session={childSession} />) })
  await act(async () => { await Promise.resolve(); await Promise.resolve() })
  const childTrigger = mount.querySelector<HTMLButtonElement>('.local-window-control > button')!
  await act(async () => { childTrigger.click() })
  const childPrimary = [...document.querySelectorAll<HTMLButtonElement>('.local-window-popover button')]
    .find(button => button.textContent?.includes('在新窗口打开此设计'))!
  expect(childPrimary.disabled).toBe(true)
  await act(async () => { childPrimary.click(); await Promise.resolve() })
  expect(openWindow).not.toHaveBeenCalled()
})

test.each(['reopened', 'lease changed', 'unchanged'])('#3226 local window observation belongs to its original editor and lease (%s)', async mode => {
  let finish!: () => void
  const wait = new Promise<void>(resolve => { finish = resolve })
  const id = editor.state.doc.id
  const observe = vi.fn(async () => {
    await wait
    return { status: 'ok', viewHash: 'old', peers: [], writable: true, documents: [{ id, revision: 2 }] }
  })
  ;(window as unknown as { coreDesktop?: DesktopBridge }).coreDesktop = {
    version: 1,
    live: { initial: vi.fn(), observe, openWindow: vi.fn() },
  } as unknown as DesktopBridge
  const session = {
    status: { busy: false },
    workspaceLeaseVersion: 1,
    noteWorkspaceLease: vi.fn(),
    refreshLocalHead: vi.fn(async () => false),
  }
  await act(async () => { root.render(<Harness editorInstance={editor} session={session as unknown as DesktopSession} />) })
  expect(observe).toHaveBeenCalledOnce()
  await act(async () => {
    if (mode === 'reopened') expect(editor.load({ ...editor.state.doc, name: 'Reopened' })).toBe(true)
    if (mode === 'lease changed') session.workspaceLeaseVersion++
    finish()
  })
  if (mode === 'unchanged') {
    expect(session.noteWorkspaceLease).toHaveBeenCalledExactlyOnceWith(true)
    expect(session.refreshLocalHead).toHaveBeenCalledExactlyOnceWith(id, 2)
  } else {
    expect(session.noteWorkspaceLease).not.toHaveBeenCalled()
    expect(session.refreshLocalHead).not.toHaveBeenCalled()
  }
})
