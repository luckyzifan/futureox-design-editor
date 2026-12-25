// Mounted variables window. jsdom is not the macOS Figma or Electron GUI.
// @ts-expect-error jsdom runtime dependency
import { JSDOM } from 'jsdom'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import App from './App'
import { Editor } from './engine'
import { blank, node } from './model'
import { interfacePreference } from './interface-preference'
import { shortcutPreference } from './shortcut-preference'
import * as localStore from './local-store'
import * as startupPreview from './startup-preview'
import { VariablesWorkspace } from './VariablesWorkspace'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => { props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false }) }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})

let dom: JSDOM, root: Root, editor: Editor | undefined
beforeEach(async () => {
  dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://design.invalid/' })
  for (const name of ['window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'PointerEvent', 'FocusEvent', 'localStorage'])
    vi.stubGlobal(name, name === 'window' ? dom.window : dom.window[name])
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('devicePixelRatio', 1)
  vi.stubGlobal('CSS', { escape: (value: string) => value })
  Object.defineProperty(dom.window, 'innerWidth', { configurable: true, value: 1440 })
  Object.defineProperty(dom.window, 'innerHeight', { configurable: true, value: 940 })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', () => 1)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  dom.window.HTMLElement.prototype.scrollTo = function () {}
  dom.window.HTMLElement.prototype.setPointerCapture = () => {}
  for (const name of ['attachEvent', 'detachEvent'] as const) {
    Object.defineProperty(dom.window.HTMLElement.prototype, name, { configurable: true, value: () => {} })
  }
  dom.window.HTMLElement.prototype.releasePointerCapture = () => {}
  Object.defineProperties(dom.window.HTMLElement.prototype, {
    clientWidth: { configurable: true, get: () => 1440 }, clientHeight: { configurable: true, get: () => 940 },
  })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 280, top: 72, right: 1000, bottom: 552, width: 720, height: 480, x: 280, y: 72, toJSON() {} })
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.spyOn(localStore, 'localOpen').mockResolvedValue(null)
  vi.spyOn(localStore, 'localList').mockResolvedValue([])
  vi.spyOn(localStore.SaveCoordinator.prototype, 'save').mockResolvedValue()
  vi.spyOn(localStore, 'localSelect').mockResolvedValue()
  vi.spyOn(startupPreview, 'readStartupPreview').mockResolvedValue(undefined)
  const set = Editor.prototype.set
  editor = undefined
  vi.spyOn(Editor.prototype, 'set').mockImplementation(function (this: Editor, patch) { editor ??= this; return set.call(this, patch) })
  interfacePreference.reset()
  shortcutPreference.set('figma-like')
  Object.defineProperty(dom.window.navigator, 'platform', { configurable: true, value: 'MacIntel' })
  const mount = document.createElement('div')
  document.body.append(mount)
  root = createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount())
  editor?.dispose()
  interfacePreference.reset()
  shortcutPreference.set('figma-like')
  dom.window.close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function pointer(type: string, x: number, y: number) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })
  Object.defineProperty(event, 'pointerId', { value: 4 })
  return event
}

test('the floating variables window drags and Escape closes it without hiding the caller', async () => {
  const owned = new Editor(blank('Variables'))
  editor = owned
  const close = vi.fn()
  await act(async () => { root.render(<VariablesWorkspace editor={owned} floating onToggleFloating={() => {}} onClose={close} />); await Promise.resolve() })
  const host = document.querySelector<HTMLElement>('#variables-workspace')!
  expect(host.getAttribute('data-floating')).toBe('true')
  expect(host.getAttribute('role')).toBe('dialog')
  expect(host.style.position).not.toBe('absolute')
  const title = host.querySelector<HTMLElement>('[data-variables-drag]')!
  const before = Number.parseFloat(host.style.left)
  await act(async () => {
    title.dispatchEvent(pointer('pointerdown', 300, 90))
    title.dispatchEvent(pointer('pointermove', 360, 140))
    title.dispatchEvent(pointer('pointerup', 360, 140))
  })
  expect(Number.parseFloat(host.style.left)).toBe(before + 60)
  expect(Number.parseFloat(host.style.top)).toBe(72 + 50)
  expect(close).not.toHaveBeenCalled()
  await act(async () => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
  expect(close).toHaveBeenCalledOnce()
  expect(owned.canUndo).toBe(false)
})

test('opening Variables from the rail floats over the canvas and Escape returns', async () => {
  await act(async () => { root.render(<App />); for (let i = 0; i < 40; i++) await Promise.resolve() })
  const resume = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('继续编辑'))!
  await act(async () => resume.click())
  for (let i = 0; i < 20; i++) await Promise.resolve()
  const rect = node('rectangle', 40, 40, 80, 60)
  editor!.change('绘制', doc => { doc.nodes[rect.id] = rect; doc.pages[0].children.push(rect.id) })
  const open = document.querySelector<HTMLButtonElement>('[title="本地设计变量"]')!
  await act(async () => open.click())
  const host = document.querySelector<HTMLElement>('#variables-workspace')!
  expect(host.getAttribute('data-floating')).toBe('true')
  expect(document.querySelector('.editor-workspace')?.hasAttribute('data-variables-active')).toBe(false)
  expect(document.querySelector('.canvas-workspace')?.hasAttribute('inert')).toBe(false)
  expect(document.querySelector('[data-testid="canvas"]')).not.toBeNull()
  expect(host.style.width).toBe('720px')
  // #6050: an empty new document uses the compact height; collections use 640px.
  expect(host.style.height).toBe('340px')
  await act(async () => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
  expect(document.querySelector('#variables-workspace')).toBeNull()
  expect(document.querySelector('[data-testid="canvas"]')).not.toBeNull()
  expect(editor!.state.doc.nodes[rect.id]).toBeTruthy()
  expect(editor!.canUndo).toBe(true)
})
