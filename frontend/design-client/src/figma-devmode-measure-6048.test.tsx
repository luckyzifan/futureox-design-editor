// Mounted full Figma App + real Editor/WASM. Only the render-device boundary
// is replaced; this is not a browser/GPU pixel or Electron window acceptance.
import { installDom, installTestGlobals } from './test-dom'
import { act } from 'react'
import type { Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import App from './App'
import { Editor } from './engine'
import { blank, node, paint } from './model'
import { interfacePreference } from './interface-preference'
import { shortcutPreference } from './shortcut-preference'
import { resetFigmaDevMode } from './figma-dev-mode'
import { setFigmaDrawMode } from './figma-toolbelt'
import { replaceCodeToolFontCache } from './tool-activation'
import { readDevMeasures } from './dev-measures'
import * as localStore from './local-store'
import * as startupPreview from './startup-preview'

vi.mock('./kernel/Surface', async () => {
  const { useLayoutEffect } = await import('react')
  return { KernelSurface(props: import('./kernel/Surface').SurfaceProps) {
    useLayoutEffect(() => { props.onPresentation?.({ ...props, epoch: props.presentationEpoch!, pixelRatio: 1, managed: false }) }, [props.document, props.pageId, props.view, props.width, props.height, props.presentationEpoch, props.onPresentation])
    return <div data-testid="surface-boundary" />
  } }
})

let dom: ReturnType<typeof installDom>, root: Root, editor: Editor | undefined, errors: unknown[][]
beforeEach(async () => {
  dom = installDom(['window', 'document', 'navigator', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLCanvasElement', 'Element', 'Node', 'Event', 'MouseEvent', 'KeyboardEvent', 'localStorage', 'getComputedStyle'])
  installTestGlobals({
    IS_REACT_ACT_ENVIRONMENT: true,
    devicePixelRatio: 1,
    CSS: { escape: (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`) },
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  })
  dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} })
  dom.window.HTMLElement.prototype.scrollTo = function () {}
  dom.window.HTMLElement.prototype.setPointerCapture = () => {}
  dom.window.HTMLElement.prototype.hasPointerCapture = () => false
  dom.window.HTMLElement.prototype.releasePointerCapture = () => {}
  Object.defineProperties(dom.window.HTMLElement.prototype, { clientWidth: { configurable: true, get: () => 1000 }, clientHeight: { configurable: true, get: () => 800 } })
  vi.spyOn(dom.window.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800, x: 0, y: 0, toJSON() {} })
  vi.spyOn(dom.window.HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
  vi.spyOn(localStore, 'localOpen').mockResolvedValue(null)
  vi.spyOn(localStore, 'localList').mockResolvedValue([])
  vi.spyOn(localStore.SaveCoordinator.prototype, 'save').mockResolvedValue()
  vi.spyOn(localStore, 'localSelect').mockResolvedValue()
  vi.spyOn(startupPreview, 'readStartupPreview').mockResolvedValue(undefined)
  const set = Editor.prototype.set; editor = undefined
  vi.spyOn(Editor.prototype, 'set').mockImplementation(function (this: Editor, patch) { editor ??= this; return set.call(this, patch) })
  errors = []; vi.spyOn(console, 'error').mockImplementation((...args) => errors.push(args))
  interfacePreference.reset(); shortcutPreference.set('figma-like'); resetFigmaDevMode(); setFigmaDrawMode(false)
  Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' })
  const mount = document.createElement('div'); document.body.append(mount); root = (await import('react-dom/client')).createRoot(mount)
})
afterEach(async () => {
  await act(async () => root.unmount()); editor?.dispose()
  interfacePreference.reset(); shortcutPreference.set('figma-like'); resetFigmaDevMode(); setFigmaDrawMode(false); replaceCodeToolFontCache()
  dom.window.close(); vi.restoreAllMocks(); vi.unstubAllGlobals(); expect(errors).toEqual([])
})
const canvas = () => document.querySelector<HTMLElement>('[data-testid="canvas"]')!
const pointer = (type: string, x: number, y: number, target: Element = canvas()) => {
  const event = new dom.window.MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 })
  Object.defineProperties(event, { pointerId: { value: 7 }, isPrimary: { value: true }, pointerType: { value: 'mouse' } })
  target.dispatchEvent(event)
  return event
}
async function render() {
  await act(async () => { root.render(<App />); for (let i = 0; i < 40; i++) await Promise.resolve() })
  const resume = [...document.querySelectorAll<HTMLButtonElement>('button')].find(button => button.textContent?.includes('继续编辑'))!
  await act(async () => resume.click())
  expect(document.querySelector('[aria-label="本机设计首页"]')).toBeNull()
}

test('#6048 Dev Mode measure button activates, snaps/retains/deletes redlines and toggles off', async () => {
  await render()
  const current = editor!
  const first = node('rectangle', 40, 40, 50, 40); first.fills = [paint('#ff0000')]
  const second = node('rectangle', 140, 40, 40, 40); second.fills = [paint('#0000ff')]
  const doc = blank('Dev measure'); doc.nodes = { [first.id]: first, [second.id]: second }; doc.pages[0].children = [first.id, second.id]
  await act(async () => {
    current.load(doc)
    current.set({ view: { x: 0, y: 0, zoom: 1 }, snap: false, snapPixels: false, tool: 'select' })
    canvas().focus()
  })
  const toggle = document.querySelector<HTMLButtonElement>('[data-testid="dev-mode-toggle"]')!
  await act(async () => { toggle.click(); for (let i = 0; i < 4; i++) await Promise.resolve() })
  const measureButton = document.querySelector<HTMLButtonElement>('[data-testid="dev-measure-tool"]')!
  expect(measureButton).not.toBeNull()
  await act(async () => { measureButton.click(); for (let i = 0; i < 6; i++) await Promise.resolve() })
  expect(measureButton.getAttribute('aria-pressed')).toBe('true')
  expect(current.state.tool).toBe('measure')

  await act(async () => {
    pointer('pointerdown', 90, 60)
    pointer('pointermove', 140, 60)
    pointer('pointerup', 140, 60)
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
  let measures = readDevMeasures(current.state.doc).filter(item => item.pageId === current.state.page)
  expect(measures).toHaveLength(1)
  expect(measures[0].from).toEqual({ x: 90, y: 60 })
  expect(measures[0].to).toEqual({ x: 140, y: 60 })

  await act(async () => {
    pointer('pointerdown', 140, 60)
    pointer('pointermove', 180, 60)
    pointer('pointerup', 180, 60)
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
  measures = readDevMeasures(current.state.doc).filter(item => item.pageId === current.state.page)
  expect(measures).toHaveLength(2)
  expect(document.querySelectorAll('[data-testid="dev-measure-line"]')).toHaveLength(2)

  const line = document.querySelector<SVGElement>('[data-testid="dev-measure-line"]')!
  await act(async () => {
    line.dispatchEvent(new dom.window.MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, clientX: 100, clientY: 60 }))
    pointer('pointerup', 100, 60)
    await Promise.resolve()
  })
  expect(line.getAttribute('data-selected')).toBe('true')
  expect(readDevMeasures(current.state.doc).filter(item => item.pageId === current.state.page)).toHaveLength(2)
  await act(async () => {
    dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }))
    for (let i = 0; i < 6; i++) await Promise.resolve()
  })
  expect(readDevMeasures(current.state.doc).filter(item => item.pageId === current.state.page)).toHaveLength(1)

  // Clicking the active `</>` toolbelt mode again returns to Design.
  await act(async () => { toggle.click(); for (let i = 0; i < 4; i++) await Promise.resolve() })
  expect(document.querySelector<HTMLElement>('.editor-shell')?.getAttribute('data-dev-mode')).toBe('off')
})
