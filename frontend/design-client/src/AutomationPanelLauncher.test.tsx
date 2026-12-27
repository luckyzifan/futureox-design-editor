// Actual React/DOM lifecycle under controlled module-load latency. This is not
// a browser/network/GPU startup measurement.
import { installDom } from './test-dom'
import { readFileSync } from 'node:fs'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { AutomationPanel } from './AutomationPanelLauncher'
import { Editor } from './engine'
import { blank } from './model'
import type { DesktopBridge } from './desktop'

type Loaded = Pick<typeof import('./AutomationPanel'), 'AutomationDialog'>
let dom: any, root: Root, mount: HTMLDivElement, editor: Editor, actual: Loaded
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (reason: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
let pending: ReturnType<typeof deferred<Loaded>>, load: ReturnType<typeof vi.fn<() => Promise<Loaded>>>
const disabled = { enabled: false, connectedClients: 0, pendingRequests: 0, journal: [] }
let status: ReturnType<typeof vi.fn>, subscribe: ReturnType<typeof vi.fn>, unsubscribe: ReturnType<typeof vi.fn>, enable: ReturnType<typeof vi.fn>
let desktop: DesktopBridge
beforeEach(async () => {
  dom = installDom(['window', 'document', 'navigator', 'HTMLElement', 'KeyboardEvent'])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  mount = document.createElement('div'); document.body.append(mount); root = createRoot(mount)
  editor = new Editor(blank('Lazy dialog'))
  actual = await vi.importActual<typeof import('./AutomationPanel')>('./AutomationPanel')
  pending = deferred<Loaded>(); load = vi.fn(() => pending.promise)
  vi.doMock('./AutomationPanel', load)
  status = vi.fn(async () => disabled); unsubscribe = vi.fn(); subscribe = vi.fn(() => unsubscribe); enable = vi.fn()
  desktop = { automation: { status, onStatus: subscribe, enable } } as unknown as DesktopBridge
})
afterEach(async () => {
  await act(async () => root.unmount())
  editor.dispose(); dom.window.close(); vi.doUnmock('./AutomationPanel'); vi.restoreAllMocks(); vi.unstubAllGlobals()
})
const trigger = () => [...mount.querySelectorAll('button')].find(button => button.textContent === '设计 API')!
const close = () => document.body.querySelector<HTMLButtonElement>('[aria-label="关闭设计 API 与 MCP"]')!
const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"]')
const key = (target: HTMLElement, value: string, shiftKey = false) => {
  const event = new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true, shiftKey })
  target.dispatchEvent(event); return event
}
async function render(onHistory?: () => void) { await act(async () => root.render(<AutomationPanel editor={editor} desktop={desktop} onHistory={onHistory} />)) }
async function open() {
  await act(async () => trigger().click())
  await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1))
}
async function loaded() { await act(async () => { pending.resolve(actual); await vi.dynamicImportSettled() }) }

test('closed launcher loads no dialog; opening immediately shows focused cancellable loading with no MCP side effects', async () => {
  await render(); expect(load).not.toHaveBeenCalled(); expect(dialog()).toBeNull()
  await open()
  expect(dialog()?.getAttribute('aria-label')).toBe('设计 API 与 MCP')
  expect(dialog()?.getAttribute('aria-modal')).toBe('true')
  expect(document.body.querySelector('[role="status"]')?.textContent).toContain('正在载入')
  expect(document.activeElement).toBe(close())
  expect(status).not.toHaveBeenCalled(); expect(subscribe).not.toHaveBeenCalled(); expect(enable).not.toHaveBeenCalled()
  await act(async () => { expect(key(close(), 'Tab').defaultPrevented).toBe(true); expect(key(close(), 'Tab', true).defaultPrevented).toBe(true) })
  expect(document.activeElement).toBe(close())
  await loaded(); expect(document.body.textContent).not.toContain('正在载入')
  expect(status).toHaveBeenCalledTimes(1); expect(subscribe).toHaveBeenCalledTimes(1); expect(enable).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(close())
})

test('closing before resolution returns focus and late success cannot mount or subscribe', async () => {
  await render(); await open(); await act(async () => close().click())
  expect(dialog()).toBeNull(); expect(document.activeElement).toBe(trigger())
  await loaded(); expect(dialog()).toBeNull(); expect(status).not.toHaveBeenCalled(); expect(subscribe).not.toHaveBeenCalled()
})

test('Escape during loading closes synchronously and an old failure stays silent', async () => {
  await render(); await open()
  await act(async () => { expect(key(close(), 'Escape').defaultPrevented).toBe(true) })
  expect(dialog()).toBeNull(); expect(document.activeElement).toBe(trigger())
  await act(async () => { pending.reject(new Error('retired import')); await vi.dynamicImportSettled() })
  expect(document.body.querySelector('[role="alert"]')).toBeNull(); expect(dialog()).toBeNull()
})

test('loaded close/reopen returns focus, unsubscribes and resets workspace/settings scopes', async () => {
  await render(); await open(); await loaded()
  const workspace = () => document.body.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="工作区 MCP 权限"]')!
  const settings = () => document.body.querySelector<HTMLButtonElement>('button[role="combobox"][aria-label="设置 MCP 权限"]')!
  const choose = async (trigger: HTMLButtonElement, value: string) => {
    await act(async () => { trigger.click() })
    await act(async () => {
      document.querySelector<HTMLButtonElement>(`[role="listbox"] [role="option"][data-value="${value}"]`)!.click()
    })
  }
  await choose(workspace(), 'write')
  await choose(settings(), 'read')
  expect(enable).not.toHaveBeenCalled()
  await act(async () => { key(close(), 'Escape') })
  expect(dialog()).toBeNull(); expect(document.activeElement).toBe(trigger()); expect(unsubscribe).toHaveBeenCalledTimes(1)
  await act(async () => trigger().click())
  expect(dialog()).not.toBeNull(); expect(load).toHaveBeenCalledTimes(1)
  expect(workspace().dataset.value).toBe('none')
  expect(settings().dataset.value).toBe('none')
  expect(document.activeElement).toBe(close()); expect(subscribe).toHaveBeenCalledTimes(2)
})

test('close/reopen while loading adopts only the newest open and unmount retires unfinished work', async () => {
  await render(); await open(); await act(async () => close().click()); await act(async () => trigger().click())
  await loaded(); expect(dialog()).not.toBeNull(); expect(subscribe).toHaveBeenCalledTimes(1)
  await act(async () => root.render(<div />)); expect(unsubscribe).toHaveBeenCalledTimes(1)
  // A fresh mounted launcher has its own lifetime even when the module resolves later.
  pending = deferred<Loaded>(); load = vi.fn(() => pending.promise); vi.doMock('./AutomationPanel', load)
  await render(); await open(); await act(async () => root.render(<div />)); await loaded()
  expect(dialog()).toBeNull(); expect(subscribe).toHaveBeenCalledTimes(1)
})

test('load failure is visible, focus stays trapped, and explicit retry recovers without enabling MCP', async () => {
  await render(); await open()
  await act(async () => { pending.reject(new Error('chunk unavailable')); await vi.dynamicImportSettled() })
  // Vitest wraps rejected module factories; assert the actual visible failure,
  // rather than assuming that mock-runner wrapper has a browser error message.
  expect(document.body.querySelector('[role="alert"]')?.textContent).toContain('面板载入失败：')
  expect(document.body.querySelector('[role="alert"]')?.textContent).not.toContain('chunk unavailable')
  const retry = [...document.body.querySelectorAll('button')].find(button => button.textContent === '重试')!
  await act(async () => { expect(key(close(), 'Tab', true).defaultPrevented).toBe(true) })
  expect(document.activeElement).toBe(retry)
  await act(async () => { expect(key(retry, 'Tab').defaultPrevented).toBe(true) }); expect(document.activeElement).toBe(close())
  pending = deferred<Loaded>(); load = vi.fn(() => pending.promise); vi.doMock('./AutomationPanel', load)
  await act(async () => retry.click()); await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(1))
  expect(document.body.querySelector('[role="alert"]')).toBeNull(); expect(document.body.textContent).toContain('正在载入'); expect(document.activeElement).toBe(close())
  await loaded(); expect(status).toHaveBeenCalledTimes(1); expect(enable).not.toHaveBeenCalled(); expect(document.activeElement).toBe(close())
})

test('history callback still closes and returns focus before opening the destination', async () => {
  const history = vi.fn(() => expect(document.activeElement).toBe(trigger()))
  await render(history); await open(); await loaded()
  const historyButton = [...document.body.querySelectorAll('button')].find(button => button.textContent === '文档版本与恢复')!
  await act(async () => historyButton.click())
  expect(history).toHaveBeenCalledTimes(1); expect(dialog()).toBeNull(); expect(unsubscribe).toHaveBeenCalledTimes(1)
})

test('production uses the lightweight entry and keeps desktop automation registration', () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
  const current = read('./AutomationPanel.tsx')
  const app = read('./App.tsx')
  expect(current).toContain('export function AutomationDialog(')
  expect(current).toContain('export { AutomationPanel } from \'./AutomationPanelLauncher\'')
  expect(current).toContain('download(out.filename,out.content ?? base64ToBytes(out.base64!),out.mimeType)')
  expect(app).toContain('const automation = desktop?.automation')
  expect(app).toContain('if (!ready || !automation || source || largeDocument || showHome) return')
  expect(app).toContain('const detach = attachDesktopAutomation(editor, automation, { host })')
  expect(app).not.toContain('<AutomationPanel')
  expect(app).not.toContain('设计 API')
  expect(app).toContain("import('./automation/bridge')")
})
