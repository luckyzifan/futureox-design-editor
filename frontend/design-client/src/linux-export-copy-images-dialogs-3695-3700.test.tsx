// Linux Figma File menu export-copy / export-images actions and Ctrl+Shift+S
// (#3695 #3700). jsdom + real Editor/DOM; host save/export boundaries are
// controlled, no Linux Electron GUI or pixel acceptance claim.
// @ts-expect-error jsdom is a test-only runtime dependency.
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { DesktopBridge, DesktopResult } from './desktop'
import { Editor } from './engine'
import { interfacePreference } from './interface-preference'
import * as localStore from './local-store'
import * as startupPreview from './startup-preview'
import { shortcutPreference } from './shortcut-preference'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => { props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false }) }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})

const bootstrap = await vi.hoisted(async () => {
  // @ts-expect-error jsdom is a test-only runtime dependency.
  const { JSDOM } = await import('jsdom')
  const dom = new JSDOM('<!doctype html><html><body></body></html>')
  for (const name of ['window', 'document', 'navigator'])
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  return dom
})
bootstrap.window.close()

let dom: any, root: Root, mount: HTMLDivElement, errors: unknown[][], editor: Editor | undefined
beforeEach(() => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of [
    'window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement',
    'HTMLTextAreaElement', 'HTMLCanvasElement', 'HTMLSelectElement', 'Element', 'Node', 'Event',
    'MouseEvent', 'PointerEvent', 'KeyboardEvent', 'CompositionEvent', 'FocusEvent', 'localStorage',
  ]) vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name] ?? dom.window.Event)
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'Linux x86_64' })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1 })
  vi.stubGlobal('cancelAnimationFrame', () => {})
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  dom.window.HTMLElement.prototype.scrollTo = function () {}
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1000 },
    clientHeight: { configurable: true, get: () => 800 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {},
  })
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.spyOn(localStore, 'localOpen').mockResolvedValue(null)
  vi.spyOn(localStore, 'localList').mockResolvedValue([])
  vi.spyOn(localStore.SaveCoordinator.prototype, 'save').mockResolvedValue()
  vi.spyOn(localStore, 'localSelect').mockResolvedValue()
  vi.spyOn(startupPreview, 'readStartupPreview').mockResolvedValue(undefined)
  const setEditor = Editor.prototype.set
  editor = undefined
  vi.spyOn(Editor.prototype, 'set').mockImplementation(function (this: Editor, patch) { editor ??= this; return setEditor.call(this, patch) })
  errors = []
  vi.spyOn(console, 'error').mockImplementation((...args) => errors.push(args))
  interfacePreference.reset()
  interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
  shortcutPreference.set('figma-like')
  delete (window as { coreDesktop?: DesktopBridge }).coreDesktop
  mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount())
  editor?.dispose()
  editor = undefined
  interfacePreference.reset()
  shortcutPreference.set('figma-like')
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  expect(errors).toEqual([])
})

function bridge(extra: Partial<DesktopBridge> = {}): DesktopBridge {
  return {
    version: 1,
    platform: 'linux',
    renderPolicy: { cpuOnly: true },
    onCommand: () => () => {},
    onCloseRequested: () => () => {},
    setDirty: async () => {},
    readRecovery: async () => ({ status: 'cancelled' }),
    writeRecovery: async () => ({ status: 'ok' }),
    openDocument: async () => ({ status: 'cancelled' }),
    saveDocument: async () => ({ status: 'cancelled' }),
    ...extra,
  } as DesktopBridge
}

function buttonsIn(element: ParentNode) {
  return [...element.querySelectorAll<HTMLButtonElement>('button')]
}
async function settle(check: () => boolean, rounds = 200) {
  for (let i = 0; i < rounds && !check(); i++) await act(async () => { await new Promise(resolve => setTimeout(resolve, 5)) })
  expect(check()).toBe(true)
}
async function flush() {
  await act(async () => { for (let i = 0; i < 30; i++) await Promise.resolve() })
}
async function renderApp(host: DesktopBridge) {
  const { default: App } = await import('./App')
  Object.defineProperty(window, 'coreDesktop', { configurable: true, value: host })
  await act(async () => {
    root.render(<App />)
    for (let i = 0; i < 40; i++) await Promise.resolve()
  })
  const resume = buttonsIn(document).find(button => button.textContent?.includes('继续编辑'))
  expect(resume).toBeTruthy()
  await act(async () => resume!.click())
  expect(document.querySelector('[aria-label="本机设计首页"]')).toBeNull()
  expect(document.querySelector('[data-testid="canvas"]')).not.toBeNull()
  expect(document.querySelector('[data-testid="app-menu-bar"]')).not.toBeNull()
}
async function activate(menuLabel: string, itemText: string) {
  const bar = document.querySelector<HTMLElement>('[data-testid="app-menu-bar"]')!
  const trigger = buttonsIn(bar).find(button => button.textContent === menuLabel)!
  expect(trigger).toBeTruthy()
  await act(async () => trigger.click())
  const dropdown = document.querySelector<HTMLElement>('.app-menu-dropdown')!
  expect(dropdown).not.toBeNull()
  const item = buttonsIn(dropdown).find(button => button.textContent?.includes(itemText))!
  expect(item).toBeTruthy()
  expect(item.disabled).toBe(false)
  // Linux Chromium pointer clicks focus the menu item before activating it.
  await act(async () => { item.focus() })
  expect(document.activeElement).toBe(item)
  await act(async () => item.click())
  await flush()
}
async function pressSaveShortcut(shift: boolean) {
  const target = document.querySelector<HTMLElement>('[data-testid="canvas"]')!
  await act(async () => {
    target.focus()
    target.dispatchEvent(new dom.window.KeyboardEvent('keydown', {
      key: 'S', code: 'KeyS', ctrlKey: true, shiftKey: shift, bubbles: true, cancelable: true,
    }))
  })
  await flush()
}

test('#3695 focused Figma File > Export design copy (.fd)… invokes the host save-as dialog', async () => {
  const saveDocument = vi.fn(async () => ({ status: 'cancelled' as const }))
  const host = bridge({ saveDocument })
  await renderApp(host)
  const inputClick = vi.spyOn(dom.window.HTMLInputElement.prototype, 'click').mockImplementation(() => {})
  const trigger = buttonsIn(document.querySelector<HTMLElement>('[data-testid="app-menu-bar"]')!)
    .find(button => button.textContent === '文件')!

  await activate('文件', '导出设计副本 (.fd)…')
  await settle(() => saveDocument.mock.calls.length === 1)
  expect(saveDocument).toHaveBeenCalledTimes(1)
  expect(saveDocument).toHaveBeenCalledWith(expect.objectContaining({
    saveAs: true,
    documentName: '未命名设计',
  }))
  expect(inputClick).not.toHaveBeenCalled()
  // #3683 focus routing: the transient popup closes back onto its menu trigger
  // so modal keyboard ownership does not drop the command.
  expect(document.querySelector('.app-menu-dropdown')).toBeNull()
  expect(document.activeElement).toBe(trigger)
})

test('#3695 focused Figma File > Export images / assets opens the app export panel', async () => {
  const host = bridge()
  await renderApp(host)
  expect(document.querySelector('[role="dialog"][aria-label="导出图像"]')).toBeNull()

  await activate('文件', '导出图像 / 资产…')
  await settle(() => document.querySelector('[role="dialog"][aria-label="导出图像"]') !== null)
  const panel = document.querySelector<HTMLElement>('[role="dialog"][aria-label="导出图像"]')!
  expect(panel.getAttribute('aria-modal')).toBe('true')
  expect(document.querySelector('.app-menu-dropdown')).toBeNull()
})

test('#3700/#7377 Figma Ctrl+Shift+S belongs exclusively to Convert to Slot (never hijacking save-as) while Ctrl+S saves and a real modal blocks it', async () => {
  const saveDocument = vi.fn(async (_request: Record<string, unknown>) => ({ status: 'cancelled' as const }))
  const host = bridge({ saveDocument })
  await renderApp(host)

  // #7377: In Figma mode, Ctrl+Shift+S belongs exclusively to Object > Slots > Convert to Slot
  // and must not fire save-as outside a main component.
  await pressSaveShortcut(true)
  await flush()
  expect(saveDocument).not.toHaveBeenCalled()

  // Ctrl+S (without Shift) remains a normal save, not Export design copy.
  await pressSaveShortcut(false)
  await settle(() => saveDocument.mock.calls.length === 1)
  expect(saveDocument.mock.calls[0][0]).toEqual(expect.objectContaining({ saveAs: false }))

  // Negative control: an actual aria-modal dialog keeps owning keyboard input,
  // so Ctrl+S must not dispatch a second host save request.
  const modal = document.createElement('div')
  modal.setAttribute('role', 'dialog')
  modal.setAttribute('aria-modal', 'true')
  document.body.append(modal)
  await pressSaveShortcut(false)
  await flush()
  expect(saveDocument).toHaveBeenCalledTimes(1)
  modal.remove()
})

test('#3700/#3466/#7377 Linux Figma & Sketch File > Export design copy request host save-as with the host dialog backdrop', async () => {
  let emitDialogState: ((state: { active: boolean }) => void) | undefined
  let resolveSave: ((result: DesktopResult<never>) => void) | undefined
  const requests: Record<string, unknown>[] = []
  const saveDocument = vi.fn((request: Record<string, unknown>) => {
    requests.push(request)
    return new Promise<DesktopResult<never>>(resolve => {
      resolveSave = resolve
      emitDialogState?.({ active: true })
    })
  })
  const inputClick = vi.spyOn(dom.window.HTMLInputElement.prototype, 'click').mockImplementation(() => {})
  interfacePreference.set({ uiMode: 'sketch', locale: 'zh-CN' })
  const host = bridge({
    saveDocument,
    onFileDialogState: callback => {
      emitDialogState = callback
      return () => { emitDialogState = undefined }
    },
  } as Partial<DesktopBridge>)
  await renderApp(host)

  // #3466: Sketch File > Export design copy (.fd)… opens the host save-as flow.
  await activate('文件', '导出设计副本 (.fd)…')
  await settle(() => saveDocument.mock.calls.length === 1)
  expect(requests[0]).toEqual(expect.objectContaining({ saveAs: true }))
  expect(document.querySelector('.host-file-dialog-backdrop')).not.toBeNull()
  expect(inputClick).not.toHaveBeenCalled()
  await act(async () => {
    emitDialogState?.({ active: false })
    resolveSave?.({ status: 'cancelled' })
    for (let i = 0; i < 20; i++) await Promise.resolve()
  })
  expect(document.querySelector('.host-file-dialog-backdrop')).toBeNull()

  // #3700/#7377: Figma File > Export design copy (.fd)… routes through the same host save-as modal.
  await act(async () => {
    interfacePreference.set({ uiMode: 'figma', locale: 'zh-CN' })
    for (let i = 0; i < 20; i++) await Promise.resolve()
  })
  await activate('文件', '导出设计副本 (.fd)…')
  await settle(() => saveDocument.mock.calls.length === 2)
  expect(requests[1]).toEqual(expect.objectContaining({ saveAs: true }))
  expect(document.querySelector('.host-file-dialog-backdrop')).not.toBeNull()
  expect(inputClick).not.toHaveBeenCalled()
  await act(async () => {
    emitDialogState?.({ active: false })
    resolveSave?.({ status: 'cancelled' })
    for (let i = 0; i < 20; i++) await Promise.resolve()
  })
  expect(document.querySelector('.host-file-dialog-backdrop')).toBeNull()
})

test('#3695 negative control: an actual modal dialog blocks both File menu export actions', async () => {
  const saveDocument = vi.fn(async () => ({ status: 'cancelled' as const }))
  const host = bridge({ saveDocument })
  await renderApp(host)
  const modal = document.createElement('div')
  modal.setAttribute('role', 'dialog')
  modal.setAttribute('aria-modal', 'true')
  document.body.append(modal)

  await activate('文件', '导出设计副本 (.fd)…')
  await activate('文件', '导出图像 / 资产…')
  await flush()
  expect(saveDocument).not.toHaveBeenCalled()
  expect(document.querySelector('[role="dialog"][aria-label="导出图像"]')).toBeNull()
  modal.remove()
})

test('#5295 Linux Figma export dialog Escape, body-target Escape, close button, and backdrop never leak canvas selection', async () => {
  const host = bridge()
  await renderApp(host)
  let node = ''
  await act(async () => {
    node = editor!.add('rectangle', { x: 10, y: 20, width: 120, height: 80 })
    editor!.select([node])
  })
  const selection = [...editor!.state.selection]
  const trigger = buttonsIn(document.querySelector<HTMLElement>('[data-testid="app-menu-bar"]')!)
    .find(button => button.textContent === '文件')!
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"][aria-label="导出图像"]')
  const closeButton = () => document.querySelector<HTMLButtonElement>('button[aria-label="关闭切图"]')
  const waitReady = () => settle(() => !!closeButton() && !dialog()?.textContent?.includes('正在加载面板'))

  await activate('文件', '导出图像 / 资产…')
  await waitReady()
  expect(closeButton()).toBeTruthy()
  expect(document.activeElement).toBe(closeButton())
  expect(document.querySelector('main.editor-workspace')?.hasAttribute('inert')).toBe(true)
  await act(async () => {
    document.activeElement!.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))
  })
  await flush()
  expect(dialog()).toBeNull()
  expect(document.activeElement).toBe(trigger)
  expect(editor!.state.selection).toEqual(selection)

  // Reopen and verify the window-level Escape fallback when the event target is body.
  await activate('文件', '导出图像 / 资产…')
  await waitReady()
  const bodyEscape = new dom.window.KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })
  await act(async () => { document.body.dispatchEvent(bodyEscape) })
  await flush()
  expect(bodyEscape.defaultPrevented).toBe(true)
  expect(dialog()).toBeNull()
  expect(document.activeElement).toBe(trigger)

  // Close button still works.
  await activate('文件', '导出图像 / 资产…')
  await waitReady()
  await act(async () => closeButton()!.click())
  await flush()
  expect(dialog()).toBeNull()
  expect(document.activeElement).toBe(trigger)

  // Clicking the dialog surface neither closes it nor selects canvas layers.
  await activate('文件', '导出图像 / 资产…')
  await waitReady()
  const panel = dialog()!
  await act(async () => {
    panel.querySelector('header strong')!.dispatchEvent(new dom.window.MouseEvent('pointerdown', { bubbles: true, cancelable: true }))
    panel.querySelector('header strong')!.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }))
  })
  await flush()
  expect(dialog()).toBe(panel)
  expect(editor!.state.selection).toEqual(selection)

  // Backdrop dismissal consumes the pointer gesture instead of selecting the canvas behind it.
  const backdrop = document.querySelector<HTMLElement>('.feature-backdrop')!
  const backdropPress = new dom.window.MouseEvent('pointerdown', { bubbles: true, cancelable: true })
  await act(async () => { backdrop.dispatchEvent(backdropPress) })
  await flush()
  expect(backdropPress.defaultPrevented).toBe(true)
  expect(dialog()).toBeNull()
  expect(editor!.state.selection).toEqual(selection)
  await act(async () => {
    const canvas = document.querySelector<HTMLElement>('[data-testid="canvas"]')!
    canvas.dispatchEvent(new dom.window.MouseEvent('pointerup', { bubbles: true, cancelable: true }))
    canvas.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }))
  })
  expect(editor!.state.selection).toEqual(selection)
  expect(document.activeElement).toBe(trigger)
})
